import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { AgentKind, CodexUpdateState, DevicesState, Prefs, SavedPrompt, SavedWorkflow, Schedule, DiscordState, TelegramState, UpdateState } from '../shared/types';
import { AgentBadge, AgentPicker, useCodexState } from './Agents';
import { errorText, hub } from './api';
import { ConfirmButton, Toggle } from './ui';
import { dateLabel, folderName } from './util';

function Row({ title, desc, children }: { title: string; desc?: ReactNode; children?: ReactNode }) {
  return (
    <div className="set-row">
      <div className="set-text">
        <div className="set-title">{title}</div>
        {desc && <div className="set-desc">{desc}</div>}
      </div>
      {children && <div className="set-ctl">{children}</div>}
    </div>
  );
}

// ---------- Telegram ----------

/** The agent that answers in the main topic of Telegram and the main channel of Discord; one switch for both. */
function PhoneMainRow() {
  const [on, setOn] = useState(true);
  useEffect(() => {
    void hub.prefs().then((p) => setOn(p.phoneMain !== false));
  }, []);
  return (
    <Row
      title="Main conversation"
      desc="In the main topic or channel you can ask anything about your chats and projects, or say what to tell one of them. Your default agent answers; it only reads, and nothing goes to a chat before you press the button. It uses a little of that agent's limit and needs Live status to be on. Off: you are asked which chat a message is for. Counts for Telegram and Discord."
    >
      <Toggle
        checked={on}
        onChange={(v) => {
          setOn(v);
          void hub.setPrefs({ phoneMain: v });
        }}
        label="Main conversation"
      />
    </Row>
  );
}

export function TelegramPanel() {
  const [st, setSt] = useState<TelegramState | null>(null);
  const [token, setToken] = useState('');
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [note, setNote] = useState('');

  useEffect(() => {
    void hub.telegram().then(setSt);
    return hub.onTelegram(setSt);
  }, []);

  const act = async (what: string, fn: () => Promise<TelegramState>) => {
    setBusy(what);
    setError('');
    setNote('');
    try {
      setSt(await fn());
      if (what === 'test') setNote('Sent. Look at Telegram on your phone.');
    } catch (e) {
      setError(errorText(e));
    }
    setBusy('');
  };

  if (!st) return <p className="set-desc">Loading…</p>;
  const link = st.botName && st.linkCode ? `https://t.me/${st.botName}?start=${st.linkCode}` : '';

  return (
    <div className="setup">
      <p className="set-intro">
        Talk to your agents from your phone. Each chat is a topic in the conversation with your bot: tap a notification and you are in the right one, then write or speak. The topic <strong>iAgentHub</strong> is for everything else: what runs, new chats, and questions about all of them.
      </p>

      {!st.configured && (
        <>
          <h3 className="setup-h">Set it up once</h3>
          <ol className="steps">
            <li>
              In Telegram, open{' '}
              <button className="link" onClick={() => void hub.openExternal('https://t.me/BotFather')}>
                @BotFather
              </button>{' '}
              and send <code>/newbot</code>. Give it any name, for example “My iAgentHub”.
            </li>
            <li>BotFather answers with a token like <code>123456789:AAH…</code>. Paste it here.</li>
          </ol>
          <form
            className="token-row"
            onSubmit={(e) => {
              e.preventDefault();
              void act('token', () => hub.telegramSetToken(token)).then(() => setToken(''));
            }}
          >
            <input type="password" value={token} onChange={(e) => setToken(e.target.value)} placeholder="Bot token from @BotFather" spellCheck={false} autoComplete="off" />
            <button className="btn primary" type="submit" disabled={!token.trim() || !!busy}>
              {busy === 'token' ? 'Checking…' : 'Connect bot'}
            </button>
          </form>
          <p className="set-desc">
            {st.secure ? 'The token is stored encrypted by your operating system and never leaves this computer except to talk to Telegram.' : 'This system can not encrypt the token, so it is stored as it is in the data folder.'}
          </p>
        </>
      )}

      {st.configured && !st.linked && (
        <>
          <h3 className="setup-h">Link your chat</h3>
          <div className="tool-row missing">
            <span className="tool-dot" />
            <div className="tool-text">
              <div className="set-title">
                Bot @{st.botName} is ready <span className="badge warn">Not linked</span>
              </div>
              <div className="set-desc">
                Press Open in Telegram, then Start in the bot. Or send the bot this code: <code className="link-code">{st.linkCode}</code>. The code works for 30 minutes, and only the chat that sends it gets messages and can answer.
              </div>
            </div>
            {link && (
              <button className="btn small primary" onClick={() => void hub.openExternal(link)}>
                Open in Telegram
              </button>
            )}
          </div>
          <p className="set-desc">This page updates by itself when the bot gets the code.</p>
        </>
      )}

      {st.configured && st.linked && (
        <>
          <div className="tool-row ok">
            <span className="tool-dot" />
            <div className="tool-text">
              <div className="set-title">
                Linked to {st.chatName} through @{st.botName} <span className="badge ok">Connected</span>
              </div>
              <div className="set-desc">{st.lastSent ? `Last message ${dateLabel(st.lastSent)}.` : 'No message sent yet.'}</div>
            </div>
            <button className="btn small" disabled={!!busy} onClick={() => void act('test', () => hub.telegramTest())}>
              {busy === 'test' ? 'Sending…' : 'Send a test'}
            </button>
          </div>
          <Row title="Send notifications" desc="Turn off to pause them without removing the bot.">
            <Toggle checked={st.enabled} onChange={(v) => void act('set', () => hub.telegramSet({ enabled: v }))} label="Send notifications" />
          </Row>
          <h4 className="set-sub">Send a message when</h4>
          <Row title="An instance needs you" desc="A question, a permission, an approval.">
            <Toggle checked={st.events.waiting} onChange={(v) => void act('set', () => hub.telegramSet({ events: { ...st.events, waiting: v } }))} label="Needs you" />
          </Row>
          <Row title="An instance is done" desc="With its full answer.">
            <Toggle checked={st.events.done} onChange={(v) => void act('set', () => hub.telegramSet({ events: { ...st.events, done: v } }))} label="Done" />
          </Row>
          <Row title="An instance stops with an error">
            <Toggle checked={st.events.error} onChange={(v) => void act('set', () => hub.telegramSet({ events: { ...st.events, error: v } }))} label="Error" />
          </Row>
          <Row title="A scheduled task starts">
            <Toggle checked={st.events.scheduled} onChange={(v) => void act('set', () => hub.telegramSet({ events: { ...st.events, scheduled: v } }))} label="Scheduled task" />
          </Row>
          <Row title="Only while I am away" desc="Nothing is sent while iAgentHub is the window in front of you.">
            <Toggle checked={st.onlyAway} onChange={(v) => void act('set', () => hub.telegramSet({ onlyAway: v }))} label="Only while away" />
          </Row>
          <Row
            title="Answer from Telegram"
            desc="What you write or say in the topic of a chat goes to that chat. Only your linked account is listened to."
          >
            <Toggle checked={st.allowReplies} onChange={(v) => void act('set', () => hub.telegramSet({ allowReplies: v }))} label="Answer from Telegram" />
          </Row>
          <PhoneMainRow />
          <Row
            title="Approve server access from Telegram"
            desc="A server request comes with the whole command and buttons: this command only, 30 min, or don't allow. So does an iMonitoring change an agent asks for, where you allowed changes. Whoever has your unlocked phone can then answer. The command and the server's name and address go through Telegram. One too long for a message is answered here."
          >
            <Toggle checked={st.approvals} onChange={(v) => void act('set', () => hub.telegramSet({ approvals: v }))} label="Approve server access from Telegram" />
          </Row>
        </>
      )}

      {st.configured && (
        <Row title="Remove the bot" desc="Forgets the token and the chat. The bot itself stays in Telegram; delete it there with /deletebot if you want.">
          <ConfirmButton label="Remove" confirmLabel="Remove the bot?" danger onConfirm={() => void act('forget', () => hub.telegramForget())} />
        </Row>
      )}
      {note && <p className="ok-text">{note}</p>}
      {(error || st.error) && (
        <div className="git-error">
          {error || st.error}{' '}
          {st.linked && !error && (
            <button className="link" onClick={() => void act('retry', () => hub.telegramRetry())}>
              Try again
            </button>
          )}
        </div>
      )}
    </div>
  );
}

// ---------- Discord ----------

export function DiscordPanel() {
  const [st, setSt] = useState<DiscordState | null>(null);
  const [token, setToken] = useState('');
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [note, setNote] = useState('');

  useEffect(() => {
    void hub.discord().then(setSt);
    return hub.onDiscord(setSt);
  }, []);

  const act = async (what: string, fn: () => Promise<DiscordState>) => {
    setBusy(what);
    setError('');
    setNote('');
    try {
      setSt(await fn());
      if (what === 'test') setNote('Sent. Look at Discord.');
    } catch (e) {
      setError(errorText(e));
    }
    setBusy('');
  };

  if (!st) return <p className="set-desc">Loading…</p>;
  const set = (patch: Parameters<typeof hub.discordSet>[0]) => void act('set', () => hub.discordSet(patch));
  const ev = (k: keyof DiscordState['events'], title: string, desc?: string) => (
    <Row title={title} desc={desc}>
      <Toggle checked={st.events[k]} onChange={(v) => set({ events: { ...st.events, [k]: v } })} label={title} />
    </Row>
  );

  return (
    <div className="setup">
      <p className="set-intro">
        Talk to your agents on Discord: each project is a channel and each chat a thread. Write or speak in a thread and it goes to that chat; write in a project’s channel and a new chat starts there.
      </p>

      {!st.configured && (
        <>
          <h3 className="setup-h">Set it up once, with a bot of your own</h3>
          <ol className="steps">
            <li>In Discord, make a server just for yourself (the + on the left), if you have none. It must have no role with the Administrator permission: whoever has one sees every channel.</li>
            <li>
              Open the{' '}
              <button className="link" onClick={() => void hub.openExternal('https://discord.com/developers/applications')}>
                Discord Developer Portal
              </button>
              , press <b>New Application</b> and name it, for example “My iAgentHub”.
            </li>
            <li>
              Under <b>Bot</b>, press <b>Reset Token</b>, copy the token and paste it here.
            </li>
          </ol>
          <form
            className="token-row"
            onSubmit={(e) => {
              e.preventDefault();
              void act('token', () => hub.discordSetToken(token)).then(() => setToken(''));
            }}
          >
            <input type="password" value={token} onChange={(e) => setToken(e.target.value)} placeholder="Bot token from the Developer Portal" spellCheck={false} autoComplete="off" />
            <button className="btn primary" type="submit" disabled={!token.trim() || !!busy}>
              {busy === 'token' ? 'Checking…' : 'Connect bot'}
            </button>
          </form>
          <p className="set-desc">
            iAgentHub also turns on Message Content Intent for this bot, so it can read what you write to it.{' '}
            {st.secure ? 'The token is stored encrypted by your operating system and goes only to Discord.' : 'This computer has no system key store to keep the token safely, so Discord can not be set up here.'}
          </p>
        </>
      )}

      {st.configured && !st.linked && (
        <>
          <h3 className="setup-h">Add the bot to your server</h3>
          <div className="tool-row missing">
            <span className="tool-dot" />
            <div className="tool-text">
              <div className="set-title">
                Bot {st.botName} is ready <span className="badge warn">Not in a server</span>
              </div>
              <div className="set-desc">Choose a server you own. The bot makes its channels there; only you see them, also when other people are in the server.</div>
            </div>
            {st.invite && (
              <button className="btn small primary" onClick={() => void hub.openExternal(st.invite!)}>
                Add to my server
              </button>
            )}
          </div>
          <p className="set-desc">This page updates by itself when the bot is in. Only {st.ownerName ?? 'your account'}, whose bot it is, is listened to.</p>
        </>
      )}

      {st.configured && st.linked && (
        <>
          <div className="tool-row ok">
            <span className="tool-dot" />
            <div className="tool-text">
              <div className="set-title">
                {st.ownerName} in {st.serverName} {st.connected ? <span className="badge ok">Connected</span> : <span className="badge warn">Connecting…</span>}
              </div>
              <div className="set-desc">{st.lastSent ? `Last message ${dateLabel(st.lastSent)}.` : 'No message sent yet.'}</div>
            </div>
            {st.open && (
              <button className="btn small" onClick={() => void hub.openExternal(st.open!)}>
                Open in Discord
              </button>
            )}
            <button className="btn small" disabled={!!busy} onClick={() => void act('test', () => hub.discordTest())}>
              {busy === 'test' ? 'Sending…' : 'Send a test'}
            </button>
          </div>
          <Row title="Send notifications" desc="Turn off to pause them. What you write there is still answered.">
            <Toggle checked={st.enabled} onChange={(v) => set({ enabled: v })} label="Send notifications" />
          </Row>
          <h4 className="set-sub">Send a message when</h4>
          {ev('waiting', 'An instance needs you', 'A question or a permission, with a button for each answer.')}
          {ev('done', 'An instance is done', 'With its answer; a long one is short first, with Show all.')}
          {ev('error', 'An instance stops with an error')}
          {ev('scheduled', 'A scheduled task starts')}
          <Row title="Only while I am away" desc="Nothing is sent while iAgentHub is the window in front of you.">
            <Toggle checked={st.onlyAway} onChange={(v) => set({ onlyAway: v })} label="Only while away" />
          </Row>
          <Row title="Answer from Discord" desc="What you write or speak goes to the chat of that thread. Only your own Discord account is listened to.">
            <Toggle checked={st.allowReplies} onChange={(v) => set({ allowReplies: v })} label="Answer from Discord" />
          </Row>
          <PhoneMainRow />
          <Row
            title="Approve server access from Discord"
            desc="A server request comes with the whole command and buttons: only this, 30 min, or don't allow. So does an iMonitoring change and an Approval step of a workflow. The command and the server name then go through Discord, and whoever has your unlocked phone can answer."
          >
            <Toggle checked={st.approvals} onChange={(v) => set({ approvals: v })} label="Approve server access from Discord" />
          </Row>
        </>
      )}

      {st.configured && (
        <Row title="Remove the bot" desc="Forgets the token, the channels and the threads here. What is in Discord stays there.">
          <ConfirmButton label="Remove" confirmLabel="Remove the bot?" danger onConfirm={() => void act('forget', () => hub.discordForget())} />
        </Row>
      )}
      {note && <p className="ok-text">{note}</p>}
      {(error || st.error) && (
        <div className="git-error">
          {error || st.error}{' '}
          {st.configured && !error && (
            <button className="link" onClick={() => void act('retry', () => hub.discordRetry())}>
              Try again
            </button>
          )}
        </div>
      )}
    </div>
  );
}

// ---------- saved prompts ----------

export function PromptsPanel() {
  const [list, setList] = useState<SavedPrompt[] | null>(null);
  const [edit, setEdit] = useState<SavedPrompt | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    void hub.prompts().then(setList);
  }, []);

  const save = async (next: SavedPrompt[]) => {
    setError('');
    try {
      setList(await hub.setPrompts(next));
    } catch (e) {
      setError(errorText(e));
    }
  };

  if (!list) return <p className="set-desc">Loading…</p>;
  const move = (i: number, d: number) => {
    const n = [...list];
    const [x] = n.splice(i, 1);
    n.splice(Math.max(0, Math.min(n.length, i + d)), 0, x);
    void save(n);
  };

  return (
    <div className="setup">
      <p className="set-intro">Messages you send often. The Prompts button above each terminal puts one in with a click; side by side, it can go to all of them.</p>
      <div className="prompt-list">
        {list.map((p, i) =>
          edit?.id === p.id ? (
            <PromptEditor
              key={p.id}
              p={edit}
              onChange={setEdit}
              onCancel={() => setEdit(null)}
              onSave={() => {
                void save(list.map((x) => (x.id === p.id ? edit : x)));
                setEdit(null);
              }}
            />
          ) : (
            <div key={p.id} className="prompt-item">
              <div className="prompt-text">
                <div className="set-title">
                  {p.title} {p.send ? <span className="badge">Sends</span> : <span className="badge">Inserts</span>}
                </div>
                <div className="set-desc truncate-2">{p.text}</div>
              </div>
              <div className="prompt-actions">
                <button className="icon-btn subtle" disabled={i === 0} onClick={() => move(i, -1)} aria-label="Move up" title="Move up">
                  <svg width="12" height="12" viewBox="0 0 12 12"><path d="M3 7.5 6 4.5l3 3" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" /></svg>
                </button>
                <button className="icon-btn subtle" disabled={i === list.length - 1} onClick={() => move(i, 1)} aria-label="Move down" title="Move down">
                  <svg width="12" height="12" viewBox="0 0 12 12"><path d="M3 4.5 6 7.5l3-3" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" /></svg>
                </button>
                <button className="btn small ghost" onClick={() => setEdit({ ...p })}>
                  Edit
                </button>
                <ConfirmButton label="Delete" confirmLabel="Delete?" danger className="small" onConfirm={() => void save(list.filter((x) => x.id !== p.id))} />
              </div>
            </div>
          ),
        )}
        {edit && !list.some((x) => x.id === edit.id) && (
          <PromptEditor
            p={edit}
            onChange={setEdit}
            onCancel={() => setEdit(null)}
            onSave={() => {
              void save([...list, edit]);
              setEdit(null);
            }}
          />
        )}
      </div>
      {!edit && (
        <button className="btn small" onClick={() => setEdit({ id: `new-${Date.now()}`, title: '', text: '', send: true })}>
          Add a prompt
        </button>
      )}
      {error && <div className="git-error">{error}</div>}
    </div>
  );
}

function PromptEditor({ p, onChange, onSave, onCancel }: { p: SavedPrompt; onChange: (p: SavedPrompt) => void; onSave: () => void; onCancel: () => void }) {
  return (
    <form
      className="prompt-edit form"
      onSubmit={(e) => {
        e.preventDefault();
        if (p.title.trim() && p.text.trim()) onSave();
      }}
    >
      <label className="field">
        <span>Name on the button</span>
        <input autoFocus value={p.title} onChange={(e) => onChange({ ...p, title: e.target.value })} placeholder="E.g. Run the tests" />
      </label>
      <label className="field">
        <span>Message</span>
        <textarea rows={3} value={p.text} onChange={(e) => onChange({ ...p, text: e.target.value })} placeholder="What the agent should do" />
      </label>
      <label className="check">
        <input type="checkbox" checked={p.send} onChange={(e) => onChange({ ...p, send: e.target.checked })} />
        <span>
          Send it right away
          <small>Off: it is put into the prompt and you finish it and press Enter.</small>
        </span>
      </label>
      <div className="form-actions">
        <button type="button" className="btn ghost" onClick={onCancel}>
          Cancel
        </button>
        <button type="submit" className="btn primary" disabled={!p.title.trim() || !p.text.trim()}>
          Save
        </button>
      </div>
    </form>
  );
}

let promptCache: SavedPrompt[] | null = null;

/** The Prompts button: picks a saved message and puts it into one terminal, or into all of them. */
export function PromptMenu({ onPick, label = 'Prompts', onManage }: { onPick: (p: SavedPrompt) => void; label?: string; onManage: () => void }) {
  const [open, setOpen] = useState(false);
  const [list, setList] = useState<SavedPrompt[] | null>(promptCache);
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!open) return;
    void hub.prompts().then((l) => {
      promptCache = l;
      setList(l);
    });
    const off = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    const key = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    window.addEventListener('mousedown', off, true);
    window.addEventListener('keydown', key, true);
    return () => {
      window.removeEventListener('mousedown', off, true);
      window.removeEventListener('keydown', key, true);
    };
  }, [open]);
  return (
    <span className="split-wrap" ref={ref}>
      <button className={`btn small ghost ${open ? 'on' : ''}`} onClick={() => setOpen((o) => !o)} aria-expanded={open}>
        {label}
      </button>
      {open && (
        <div className="split-menu prompt-menu" role="menu">
          {list === null && <div className="split-menu-empty">Loading…</div>}
          {list?.length === 0 && <div className="split-menu-empty">No saved prompts yet.</div>}
          {list?.map((p) => (
            <button
              key={p.id}
              role="menuitem"
              className="split-opt"
              title={p.text}
              onClick={() => {
                setOpen(false);
                onPick(p);
              }}
            >
              <span className="truncate">{p.title}</span>
              {!p.send && <small className="pm-hint">inserts</small>}
            </button>
          ))}
          <button
            role="menuitem"
            className="split-opt all"
            onClick={() => {
              setOpen(false);
              onManage();
            }}
          >
            Edit prompts…
          </button>
        </div>
      )}
    </span>
  );
}

// ---------- scheduled tasks ----------

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

function whenText(s: Schedule): string {
  const w = s.when;
  if (w.kind === 'daily') return `Every day at ${w.time}`;
  if (w.kind === 'once') return `Once, ${w.date} at ${w.time}`;
  if (w.kind === 'monthly') return `Monthly on day ${(w.dates ?? []).join(', ')} at ${w.time}`;
  const d = [...(w.days ?? [])].sort();
  const label = d.join(',') === '1,2,3,4,5' ? 'Weekdays' : d.join(',') === '0,6' ? 'Weekends' : d.map((x) => DAYS[x]).join(', ');
  return `${label} at ${w.time}`;
}

export function blank(agent: AgentKind, cwd: string): Schedule {
  const tomorrow = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
  return { id: '', name: '', cwd, agent, task: '', worktree: false, enabled: true, when: { kind: 'weekly', time: '08:00', days: [1, 2, 3, 4, 5], date: tomorrow } };
}

export function SchedulesPanel({ prefs }: { prefs: Prefs }) {
  const [list, setList] = useState<Schedule[] | null>(null);
  const [edit, setEdit] = useState<Schedule | null>(null);
  const [error, setError] = useState('');
  const [codex] = useCodexState();
  const [devs, setDevs] = useState<DevicesState | null>(null);
  const [flows, setFlows] = useState<SavedWorkflow[]>([]);
  useEffect(() => {
    void hub.workflows().then((st) => setFlows(st.workflows));
    return hub.onWorkflows((st) => setFlows(st.workflows));
  }, []);

  useEffect(() => {
    void hub.schedules().then(setList);
    void hub.devices().then(setDevs);
    return hub.onSchedules(setList);
  }, []);
  /** Computers a task can run on (Settings → Devices); only shown when there is more than this one. */
  const computers = devs && devs.peers.length ? [{ id: devs.me.id, name: `${devs.me.name} (this computer)` }, ...devs.peers.map((p) => ({ id: p.id, name: p.name }))] : [];
  const runsOn = (s: Schedule) => (devs && s.device && s.device !== devs.me.id ? (devs.peers.find((p) => p.id === s.device)?.name ?? 'another computer') : '');

  const act = async (fn: () => Promise<Schedule[]>) => {
    setError('');
    try {
      setList(await fn());
      return true;
    } catch (e) {
      setError(errorText(e));
      return false;
    }
  };

  if (!list) return <p className="set-desc">Loading…</p>;
  return (
    <div className="setup">
      <p className="set-intro">
        Start a chat or a workflow at a set time, for example every weekday at 08:00: “Review yesterday’s commits and list problems”. A chat can also plan one when you ask it to
        (you approve it first); it can then go on in that same chat at that time. Tasks are kept across restarts and updates. A time missed while iAgentHub was not running still
        starts up to an hour late (or as long as the task says); later, you are told and can start it.
      </p>
      {list.length === 0 && !edit && <p className="set-desc">No scheduled tasks yet.</p>}
      <div className="prompt-list">
        {list.map((s) =>
          edit?.id === s.id ? null : (
            <div key={s.id} className={`prompt-item ${s.enabled ? '' : 'off'}`}>
              <div className="prompt-text">
                <div className="set-title">
                  {s.workflowId ? <span className="badge">Workflow</span> : <AgentBadge agent={s.agent} />} {s.name}
                </div>
                <div className="set-desc">
                  {whenText(s)} · {s.workflowId ? flows.find((w) => w.id === s.workflowId)?.name || 'Workflow missing' : folderName(s.cwd)}
                  {s.worktree ? ' · own working copy' : ''}
                  {s.sameChat ? ' · same chat each time' : ''}
                  {runsOn(s) ? ` · runs on ${runsOn(s)}` : ''}
                </div>
                {s.createdBy && (
                  <div className="set-desc">
                    Planned by the chat “{s.createdBy.name || 'a chat'}”{s.resume ? ', which goes on with it then' : ''}
                    {s.graceMinutes && s.graceMinutes !== 60 ? ` · may start up to ${s.graceMinutes >= 120 ? `${Math.round(s.graceMinutes / 60)} hours` : `${s.graceMinutes} minutes`} late` : ''}
                  </div>
                )}
                <div className="set-desc">
                  {s.enabled && s.nextRun ? `Next: ${dateLabel(s.nextRun)}` : s.enabled ? 'No next time' : 'Paused'}
                  {s.lastRun && s.lastResult ? ` · Last: ${dateLabel(s.lastRun)}, ${s.lastResult}` : ''}
                </div>
              </div>
              <div className="prompt-actions">
                <Toggle checked={s.enabled} onChange={(v) => void act(() => hub.saveSchedule({ ...s, enabled: v }))} label="Enabled" />
                <button className="btn small ghost" onClick={() => void act(() => hub.runSchedule(s.id))} title="Start it now">
                  Run now
                </button>
                <button className="btn small ghost" onClick={() => setEdit({ ...s, when: { ...s.when, days: s.when.days ?? [1, 2, 3, 4, 5], date: s.when.date ?? new Date().toISOString().slice(0, 10) } })}>
                  Edit
                </button>
                <ConfirmButton label="Delete" confirmLabel="Delete?" danger className="small" onConfirm={() => void act(() => hub.deleteSchedule(s.id))} />
              </div>
            </div>
          ),
        )}
      </div>
      {edit && (
        <ScheduleEditor
          s={edit}
          codex={codex}
          computers={computers}
          flows={flows}
          onChange={setEdit}
          onCancel={() => {
            setEdit(null);
            setError('');
          }}
          onSave={async () => {
            if (await act(() => hub.saveSchedule(edit))) setEdit(null);
          }}
        />
      )}
      {!edit && (
        <button className="btn small" onClick={() => setEdit(blank(prefs.defaultAgent ?? 'claude', prefs.lastCwd || prefs.projectsRoot || ''))}>
          Add a scheduled task
        </button>
      )}
      {error && <div className="git-error">{error}</div>}
    </div>
  );
}

export function ScheduleEditor({
  s,
  codex,
  computers,
  flows,
  onChange,
  onSave,
  onCancel,
}: {
  s: Schedule;
  codex: ReturnType<typeof useCodexState>[0];
  computers: { id: string; name: string }[];
  flows?: SavedWorkflow[];
  onChange: (s: Schedule) => void;
  onSave: () => void;
  onCancel: () => void;
}) {
  const w = s.when;
  const workflow = flows?.find((f) => f.id === s.workflowId);
  const ready = s.workflowId ? !!workflow?.cwd && !workflow.from : !!s.task.trim() && !!s.cwd.trim();
  const setWhen = (patch: Partial<Schedule['when']>) => onChange({ ...s, when: { ...w, ...patch } });
  return (
    <form
      className="prompt-edit form"
      onSubmit={(e) => {
        e.preventDefault();
        onSave();
      }}
    >
      {flows && !s.createdBy && (flows.length > 0 || s.workflowId) && (
        <label className="field">
          <span>Start</span>
          <select value={s.workflowId ?? ''} onChange={(e) => onChange({ ...s, workflowId: e.target.value || undefined })}>
            <option value="">Chat</option>
            {s.workflowId && !workflow && <option value={s.workflowId} disabled>Workflow missing</option>}
            {flows.map((f) => (
              <option key={f.id} value={f.id} disabled={!!f.from || !f.cwd}>
                {f.name}{f.from ? ' · Run or edit here first' : !f.cwd ? ' · Choose a fixed project first' : ''}
              </option>
            ))}
          </select>
          {s.workflowId && <small className="muted">Runs on this computer in {workflow?.cwd || 'the workflow project'}. Check progress in Workflows.</small>}
        </label>
      )}
      {!s.workflowId && <>
      <div className="field agent-field">
        <span>Agent</span>
        <AgentPicker value={s.agent} onChange={(a) => onChange({ ...s, agent: a })} codex={codex} />
      </div>
      <label className="field">
        <span>Task</span>
        <textarea autoFocus rows={3} value={s.task} onChange={(e) => onChange({ ...s, task: e.target.value })} placeholder="E.g. Review yesterday’s commits in this project and list problems you find." />
      </label>
      <label className="field">
        <span>Project folder</span>
        <div className="folder-row">
          <input value={s.cwd} onChange={(e) => onChange({ ...s, cwd: e.target.value })} spellCheck={false} />
          <button
            type="button"
            className="btn"
            onClick={async () => {
              const p = await hub.pickFolder(s.cwd || undefined);
              if (p) onChange({ ...s, cwd: p });
            }}
          >
            Browse…
          </button>
        </div>
      </label>
      </>}
      <div className="field">
        <span>When</span>
        <div className="when-row">
          <div className="segmented small">
            {(
              [
                ['daily', 'Every day'],
                ['weekly', 'On days'],
                ['monthly', 'Monthly'],
                ['once', 'Once'],
              ] as const
            ).map(([v, l]) => (
              <button type="button" key={v} className={w.kind === v ? 'on' : ''} onClick={() => setWhen(v === 'monthly' && !w.dates?.length ? { kind: v, dates: [1] } : { kind: v })}>
                {l}
              </button>
            ))}
          </div>
          {w.kind === 'once' && <input type="date" className="mini-input" value={w.date ?? ''} onChange={(e) => setWhen({ date: e.target.value })} />}
          <input type="time" className="mini-input" value={w.time} onChange={(e) => setWhen({ time: e.target.value })} />
        </div>
        {w.kind === 'weekly' && (
          <div className="chips">
            {[1, 2, 3, 4, 5, 6, 0].map((d) => {
              const on = (w.days ?? []).includes(d);
              return (
                <button type="button" key={d} className={`chip ${on ? 'on' : ''}`} onClick={() => setWhen({ days: on ? (w.days ?? []).filter((x) => x !== d) : [...(w.days ?? []), d] })}>
                  {DAYS[d]}
                </button>
              );
            })}
          </div>
        )}
        {w.kind === 'monthly' && (
          <>
            <div className="chips month-days">
              {Array.from({ length: 31 }, (_, i) => i + 1).map((d) => {
                const on = (w.dates ?? []).includes(d);
                return (
                  <button type="button" key={d} className={`chip ${on ? 'on' : ''}`} onClick={() => setWhen({ dates: on ? (w.dates ?? []).filter((x) => x !== d) : [...(w.dates ?? []), d].sort((a, b) => a - b) })}>
                    {d}
                  </button>
                );
              })}
            </div>
            <div className="set-desc">Pick one or more days of the month. A day a month does not have (29–31) runs on its last day.</div>
          </>
        )}
        {w.kind === 'once' && <div className="set-desc">Removed from the list once it has started. To repeat it, choose Every day, On days or Monthly.</div>}
      </div>
      {!s.workflowId && <>
      {computers.length > 1 && (
        <label className="field">
          <span>Runs on</span>
          <select value={s.device || computers[0].id} onChange={(e) => onChange({ ...s, device: e.target.value })}>
            {computers.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        </label>
      )}
      <label className="check">
        <input type="checkbox" checked={s.worktree} onChange={(e) => onChange({ ...s, worktree: e.target.checked })} />
        <span>
          Own working copy
          <small>Works on a new branch (needs Git), so it does not touch what you are working on.</small>
        </span>
      </label>
      {s.when.kind !== 'once' && !s.createdBy && (
        <label className="check">
          <input type="checkbox" checked={!!s.sameChat} onChange={(e) => onChange({ ...s, sameChat: e.target.checked, resume: e.target.checked ? s.resume : undefined })} />
          <span>
            Same chat every time
            <small>Each run goes on in the chat of the first run, so it knows what it found before. Off: each run starts a new chat.</small>
          </span>
        </label>
      )}
      </>}
      <label className="field">
        <span>Name in the list</span>
        <input value={s.name} onChange={(e) => onChange({ ...s, name: e.target.value })} placeholder={s.workflowId ? 'Leave empty to use the workflow name' : 'Leave empty to use the first words of the task'} />
      </label>
      <div className="form-actions">
        <button type="button" className="btn ghost" onClick={onCancel}>
          Cancel
        </button>
        <button type="submit" className="btn primary" disabled={!ready}>
          Save
        </button>
      </div>
    </form>
  );
}

// ---------- updates ----------

export function useUpdates(): UpdateState | null {
  const [u, setU] = useState<UpdateState | null>(null);
  useEffect(() => {
    void hub.updates().then(setU);
    return hub.onUpdate(setU);
  }, []);
  return u;
}

export function UpdatesPanel({ prefs, onPrefs }: { prefs: Prefs; onPrefs: (p: Partial<Prefs>) => void }) {
  const u = useUpdates();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const check = async () => {
    setBusy(true);
    setError('');
    try {
      await hub.updates(true);
    } catch (e) {
      setError(errorText(e));
    }
    setBusy(false);
  };
  return (
    <div className="setup">
      <Row title="Look for new versions" desc="On start and every six hours, iAgentHub asks GitHub whether there is a newer iAgentHub and a newer Codex CLI. Nothing is installed without you.">
        <Toggle checked={prefs.checkUpdates !== false} onChange={(v) => onPrefs({ checkUpdates: v })} label="Look for new versions" />
      </Row>
      <Row
        title={u?.available ? `Version ${u.latest} is available` : 'You have the newest version'}
        desc={
          u
            ? `This is version ${u.current}.${u.checkedAt ? ` Checked ${dateLabel(u.checkedAt)}.` : ' Not checked yet.'}${u.latest && !u.available ? ` Newest on GitHub: ${u.latest}.` : ''}`
            : 'Loading…'
        }
      >
        <button className="btn small ghost" disabled={busy} onClick={() => void check()}>
          {busy ? 'Checking…' : 'Check now'}
        </button>
        {u?.available && <UpdateButton u={u} />}
      </Row>
      {u?.available && u.notes && (
        <>
          <h4 className="set-sub">What’s new in {u.latest}</h4>
          <pre className="release-notes">{u.notes}</pre>
        </>
      )}
      {(error || u?.error) && <div className="git-error">{error || u?.error}</div>}
      <CodexUpdateRow />
    </div>
  );
}

export function useCodexUpdates(): CodexUpdateState | null {
  const [u, setU] = useState<CodexUpdateState | null>(null);
  useEffect(() => {
    void hub.codexUpdates().then(setU);
    return hub.onCodexUpdate(setU);
  }, []);
  return u;
}

const HOW: Record<NonNullable<CodexUpdateState['how']>, string> = { winget: 'winget', brew: 'Homebrew', npm: 'npm', openai: "OpenAI's installer" };

/** Updates Codex and shows what the installer says. */
export function CodexUpdateButton({ u, onError }: { u: CodexUpdateState; onError?: (m: string) => void }) {
  const run = () =>
    void hub.codexUpdateRun().catch((e) => {
      onError?.(errorText(e));
    });
  return (
    <button className="btn small primary" disabled={!!u.updating} onClick={run} title={u.how ? `Updates Codex with ${HOW[u.how]}, the way it was installed` : undefined}>
      {u.updating ? 'Updating Codex…' : `Update Codex to ${u.latest}`}
    </button>
  );
}

/** Settings → Updates: the Codex CLI. */
function CodexUpdateRow() {
  const u = useCodexUpdates();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [log, setLog] = useState<string[]>([]);
  useEffect(() => hub.onSetupLog((l) => !l.startsWith('CODE:') && setLog((x) => [...x.slice(-200), l])), []);
  if (!u || (!u.installed && !u.checkedAt)) return null;
  if (!u.installed) return null;
  const check = async () => {
    setBusy(true);
    setError('');
    try {
      await hub.codexUpdates(true);
    } catch (e) {
      setError(errorText(e));
    }
    setBusy(false);
  };
  return (
    <>
      <h4 className="set-sub">Codex CLI</h4>
      <Row
        title={u.available ? `Codex ${u.latest} is available` : 'Codex is up to date'}
        desc={`You have ${u.installed}.${u.checkedAt ? ` Checked ${dateLabel(u.checkedAt)}.` : ''}${u.how ? ` Updated with ${HOW[u.how]}, the way it was installed.` : ''} Codex instances need to be closed while it updates; continue them afterwards.`}
      >
        <button className="btn small ghost" disabled={busy || !!u.updating} onClick={() => void check()}>
          {busy ? 'Checking…' : 'Check now'}
        </button>
        {u.available && <CodexUpdateButton u={u} onError={setError} />}
      </Row>
      {(error || u.error) && <div className="git-error">{error || u.error}</div>}
      {log.length > 0 && <pre className="setup-log">{log.join('\n')}</pre>}
    </>
  );
}

/** A slim bar under the title bar when a newer Codex CLI is out. */
export function CodexUpdateBanner({ onDetails }: { onDetails: () => void }) {
  const u = useCodexUpdates();
  const [hidden, setHidden] = useState('');
  const [error, setError] = useState('');
  if (!u?.available || hidden === u.latest) return null;
  return (
    <div className="update-bar" role="status">
      <span>
        Codex {u.latest} is available. You have {u.installed}.{error && <span className="err-text"> {error}</span>}
      </span>
      <button className="btn small ghost" onClick={onDetails}>
        Details
      </button>
      <CodexUpdateButton u={u} onError={setError} />
      <button className="icon-btn subtle" onClick={() => setHidden(u.latest ?? '')} aria-label="Not now" title="Not now">
        <svg width="12" height="12" viewBox="0 0 14 14"><path d="M3 3l8 8M11 3l-8 8" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" /></svg>
      </button>
    </div>
  );
}

function UpdateButton({ u }: { u: UpdateState }) {
  const [err, setErr] = useState('');
  if (u.downloading !== undefined)
    return (
      <span className="update-progress">
        <span className="us-bar">
          <i style={{ width: `${u.downloading}%` }} />
        </span>
        {u.downloading < 100 ? `${u.downloading}%` : 'Installing…'}
      </span>
    );
  return (
    <>
      <button className="btn small primary" title={err || undefined} onClick={() => { setErr(''); void hub.updateInstall().catch((e) => setErr(errorText(e))); }}>
        {u.canInstall ? (u.restarts ? 'Install and restart' : 'Download') : 'Open the release'}
      </button>
    </>
  );
}

/** A slim bar under the title bar when a new version is out. */
export function UpdateBanner({ onDetails }: { onDetails: () => void }) {
  const u = useUpdates();
  const [hidden, setHidden] = useState('');
  if (!u?.available || hidden === u.latest) return null;
  return (
    <div className="update-bar" role="status">
      <span>
        iAgentHub {u.latest} is available. You have {u.current}.{u.error && <span className="err-text"> {u.error}</span>}
      </span>
      <button className="btn small ghost" onClick={onDetails}>
        What’s new
      </button>
      <UpdateButton u={u} />
      <button className="icon-btn subtle" onClick={() => setHidden(u.latest ?? '')} aria-label="Not now" title="Not now">
        <svg width="12" height="12" viewBox="0 0 14 14"><path d="M3 3l8 8M11 3l-8 8" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" /></svg>
      </button>
    </div>
  );
}

/** Above the terminal: scheduled tasks missed while iAgentHub was not running, to start now or let wait. */
export function MissedTasksBar({ onError }: { onError: (m: string) => void }) {
  const [list, setList] = useState<Schedule[]>([]);
  useEffect(() => {
    void hub
      .schedules()
      .then(setList)
      .catch(() => {});
    return hub.onSchedules(setList);
  }, []);
  const missed = list.filter((s) => s.missedAt);
  if (!missed.length) return null;
  const act = (fn: () => Promise<Schedule[]>) => void fn().then(setList, (e) => onError(errorText(e)));
  return (
    <div className="missed-bar" role="status">
      {missed.slice(0, 4).map((s) => (
        <div className="missed-row" key={s.id}>
          <span>
            <b>Missed:</b> {s.name}, due {dateLabel(s.missedAt!)}. iAgentHub was not running then.
          </span>
          <button className="btn small primary" onClick={() => act(() => hub.runSchedule(s.id))}>
            Run now
          </button>
          <button className="btn small ghost" onClick={() => act(() => hub.dismissMissed(s.id))} title={s.when.kind === 'once' ? 'It does not run' : 'It waits for its next time'}>
            {s.when.kind === 'once' ? 'Skip it' : 'Wait for next time'}
          </button>
        </div>
      ))}
      {missed.length > 4 && <div className="missed-row muted small">and {missed.length - 4} more in Workflows → Scheduled tasks</div>}
    </div>
  );
}
