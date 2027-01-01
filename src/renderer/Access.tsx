import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { AccessChoice, AccessEntry, AccessMode, AccessPart, AccessRequest, AccessRoPlan, AccessRule, AccessSource, AccessState, AgentKind, Prefs, Schedule, DevicesState } from '../shared/types';
import { AGENT_KINDS, AGENT_LABEL, asAgent } from '../shared/agents';
import { visible } from '../shared/visible';
import { AgentScope } from './Agents';
import { EVERY, fits, marked, markFrom } from '../main/accessRules';
import { FolderRules, RuleDialog } from './AccessRules';
import { errorText, hub } from './api';
import { Modal } from './Modals';
import { ConfirmButton } from './ui';
import { dateLabel } from './util';

/** Which agents may use one server or tenant: one switch per agent, so a new agent is simply one more. */
export function ServerAgents({
  value,
  onChange,
  disabled,
  label = 'Who may ask for this server',
  allowNone = false,
}: {
  value: AgentKind[];
  onChange: (a: AgentKind[]) => void;
  disabled?: boolean;
  label?: string;
  allowNone?: boolean;
}) {
  return (
    <div className="segmented small access-for" role="group" aria-label={label} title={value.length ? undefined : 'For nobody yet: choose who may use it'}>
      {AGENT_KINDS.map((a) => {
        const on = value.includes(a);
        const last = on && value.length === 1 && !allowNone;
        return (
          <button
            key={a}
            type="button"
            aria-pressed={on}
            className={on ? 'on' : ''}
            disabled={disabled}
            title={last ? 'At least one agent; remove the server instead' : undefined}
            onClick={(ev) => {
              ev.preventDefault();
              if (last) return;
              onChange(on ? value.filter((x) => x !== a) : [...value, a]);
            }}
          >
            {AGENT_LABEL[a]}
          </button>
        );
      })}
    </div>
  );
}

const MODES: { id: AccessMode; label: string; title: string }[] = [
  {
    id: 'ask',
    label: 'Ask',
    title: 'Every command waits for your approval. With a read-only account, reading commands run without asking, as that account; everything else still asks.',
  },
  {
    id: 'read',
    label: 'Read',
    title:
      'Commands that only read (cat, grep, journalctl, systemctl status, apt list, docker ps and the like, and GET calls of the API) run without asking. Without a read-only account they run with the account from Remote Desktop Manager, so only iAgentHub\'s check of the command protects the server. Anything that could change something, or that iAgentHub can not tell is only reading, waits for your approval.',
  },
  { id: 'write', label: 'Read & write', title: 'Every command runs without asking, with the account from Remote Desktop Manager. Each one is still written to the log below.' },
];

/** What a server runs without asking. */
function ServerMode({ value, onChange, disabled }: { value: AccessMode; onChange: (m: AccessMode) => void; disabled?: boolean }) {
  return (
    <div className="segmented small access-mode" role="group" aria-label="What runs without asking">
      {MODES.map((m) => (
        <button
          key={m.id}
          type="button"
          aria-pressed={value === m.id}
          className={`${value === m.id ? 'on' : ''} mode-${m.id}`}
          disabled={disabled}
          title={m.title}
          onClick={(ev) => {
            ev.preventDefault();
            if (value === m.id) return;
            if (m.id === 'write' && !window.confirm('Let agents run every command on this server without asking? Use this only for a server where a mistake does no harm.')) return;
            onChange(m.id);
          }}
        >
          {m.label}
        </button>
      ))}
    </div>
  );
}

const pad2 = (n: number) => String(n).padStart(2, '0');
const localDate = (d: Date) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
const timeLabel = (t: number) => new Date(t).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
const dayLabel = (t: number) => new Date(t).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' });
const DURATIONS_MIN = [30, 60, 120, 180, 240, 360, 480];

/**
 * Approves a time ahead for changes, e.g. tonight 02:00 to 04:00 for the nightly update task, on the servers picked
 * here. Outside it, changes ask as always; reading runs as the read-only account all the time.
 */
function TimeGrantDialog({ st, servers, onClose, onState }: { st: AccessState; servers: AccessEntry[]; onClose: () => void; onState: (s: AccessState) => void }) {
  const [tasks, setTasks] = useState<Schedule[]>([]);
  useEffect(() => {
    void hub.schedules().then((l) => setTasks(l.filter((x) => x.enabled && !x.workflowId)));
  }, []);
  const def = useMemo(() => {
    const d = new Date();
    if (d.getHours() >= 2) d.setDate(d.getDate() + 1);
    return localDate(d);
  }, []);
  const [ids, setIds] = useState<string[]>([]);
  const [date, setDate] = useState(def);
  const [time, setTime] = useState('02:00');
  const [minutes, setMinutes] = useState(120);
  const [forWho, setForWho] = useState('');
  const [snaps, setSnaps] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    if (!forWho) setForWho(tasks[0] ? `task:${tasks[0].id}` : 'agent:claude');
  }, [tasks, forWho]);
  const task = forWho.startsWith('task:') ? tasks.find((t) => t.id === forWho.slice(5)) : undefined;
  const agent: AgentKind = task ? task.agent : asAgent(forWho.replace(/^agent:/, ''));
  const usable = servers.filter((e) => (st.agents?.[e.id] ?? ['claude']).includes(agent));
  const approve = async () => {
    setBusy(true);
    setError('');
    try {
      onState(await hub.accessAddTimeGrant({ entryIds: ids.filter((id) => usable.some((e) => e.id === id)), date, time, minutes, agent, ...(task ? { scheduleId: task.id } : {}), ...(snaps ? {} : { noSnapshots: true }) }));
      onClose();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title="Approve a time for changes" onClose={() => !busy && onClose()} className="access-prompt time-grant">
      <div className="ap-body">
        <p className="set-desc">
          For work at night, such as updates: in this time, changes on the servers you pick run without asking. Before and after it, changes ask as always. Reading runs as the read-only
          account all the time.
        </p>
        <div className="tg-row">
          <label>
            <span>Day</span>
            <input type="date" value={date} min={localDate(new Date())} onChange={(e) => setDate(e.target.value)} />
          </label>
          <label>
            <span>From</span>
            <input type="time" value={time} onChange={(e) => setTime(e.target.value)} />
          </label>
          <label>
            <span>For</span>
            <select value={minutes} onChange={(e) => setMinutes(Number(e.target.value))}>
              {DURATIONS_MIN.map((m) => (
                <option key={m} value={m}>
                  {m < 60 ? `${m} min` : `${m / 60} h`}
                </option>
              ))}
            </select>
          </label>
        </div>
        <label className="tg-who">
          <span>Who may change things</span>
          <select value={forWho} onChange={(e) => setForWho(e.target.value)}>
            {tasks.map((t) => (
              <option key={t.id} value={`task:${t.id}`}>
                Only the scheduled task “{t.name}” ({AGENT_LABEL[t.agent]})
              </option>
            ))}
            <option value="agent:claude">Any Claude instance</option>
            <option value="agent:codex">Any Codex instance</option>
            <option value="agent:gemini">Any Gemini instance</option>
          </select>
        </label>
        {!task && <p className="ap-notread">Any instance of {AGENT_LABEL[agent]} may change these servers in this time, also one you start from the chat. A scheduled task is safer.</p>}
        <div className="ap-label">Servers</div>
        {usable.length === 0 && <p className="set-desc">No ticked server is for {AGENT_LABEL[agent]}.</p>}
        <div className="tg-servers">
          {usable.map((e) => (
            <label key={e.id} className="ap-keep">
              <input type="checkbox" checked={ids.includes(e.id)} onChange={(ev) => setIds((x) => (ev.target.checked ? [...x, e.id] : x.filter((y) => y !== e.id)))} />
              <span>
                {e.name} <span className="access-folder">{kindLabel(e)}</span>
              </span>
            </label>
          ))}
        </div>
        <label className="ap-keep tg-snap">
          <input type="checkbox" checked={snaps} onChange={(ev) => setSnaps(ev.target.checked)} />
          <span>
            Snapshot before the first change on each server that is a VM on a Proxmox host on the list. It is removed when the agent reports that all runs as before, and kept when not.
          </span>
        </label>
        {error && <div className="git-error">{error}</div>}
      </div>
      <div className="ap-actions">
        <button className="btn ghost" disabled={busy} onClick={onClose}>
          Cancel
        </button>
        <button className="btn primary" disabled={busy || !ids.some((id) => usable.some((e) => e.id === id))} onClick={() => void approve()}>
          {busy ? (snaps ? 'Finding the VMs…' : 'Approving…') : 'Approve this time'}
        </button>
      </div>
    </Modal>
  );
}

/**
 * Makes or removes the read-only account of one server. Making it first checks the server (reading only), then shows
 * every command that will run, and runs them only on the button.
 */
function RoDialog({ entry, st, action, onClose, onState }: { entry: AccessEntry; st: AccessState; action: 'create' | 'remove'; onClose: () => void; onState: (s: AccessState) => void }) {
  const [user, setUser] = useState(st.roUser || 'iagenthub-ro');
  const [everyServer, setEveryServer] = useState(true);
  const [plan, setPlan] = useState<AccessRoPlan | null>(null);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const load = async (u?: string) => {
    setBusy('check');
    setError('');
    try {
      setPlan(await hub.accessRoPlan(entry.id, action, u));
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy('');
    }
  };
  useEffect(() => {
    if (action === 'remove') void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const apply = async () => {
    if (!plan) return;
    setBusy('apply');
    setError('');
    try {
      onState(await hub.accessRoApply(entry.id, action === 'create' && everyServer, plan.plan));
      onClose();
    } catch (e) {
      setError(errorText(e));
      setPlan(null);
    } finally {
      setBusy('');
    }
  };
  const win = isWin(entry);
  const sys = plan ? (plan.system === 'windows' ? plan.version || 'Windows' : plan.system === 'esxi' ? 'VMware ESXi' : plan.pve ? 'Proxmox VE' : 'Linux') : '';
  return (
    <Modal title={action === 'create' ? `Read-only account on ${entry.name}` : `Remove the read-only account on ${entry.name}`} onClose={() => !busy && onClose()} className="access-prompt ro-dialog">
      <div className="ap-body">
        {action === 'create' && !plan && (
          <>
            {win ? (
              <>
                <p className="set-desc">
                  Reading commands then always run as this user, without asking, whatever the server is set to; changes still ask. It is a local user that is not an administrator: it may
                  sign in over WinRM and read event logs and performance counters, so Windows itself refuses a change even if a command was misjudged.
                </p>
                <p className="set-desc">
                  Its password is made and kept on this computer. Another computer gets it only when you share it in Settings → Devices; otherwise it needs a user with another name.
                  Nothing is restarted on the server.
                </p>
              </>
            ) : (
              <>
                <p className="set-desc">
                  Reading commands then always run as this user, without asking, whatever the server is set to; changes still ask. The user has no password and no sudo, so the server
                  itself refuses a change even if a command was misjudged. On Proxmox VE it also gets an API token with the PVEAuditor role.
                </p>
                <p className="set-desc">
                  The key is made and kept on this computer. Another computer gets it only when you share it in Settings → Devices. Nothing is restarted on the
                  server.
                </p>
              </>
            )}
            <label className="ro-name">
              <span>User name</span>
              <input value={user} onChange={(e) => setUser(e.target.value)} spellCheck={false} maxLength={win ? 20 : 32} autoFocus />
            </label>
            <label className="ap-keep">
              <input type="checkbox" checked={everyServer} onChange={(e) => setEveryServer(e.target.checked)} />
              <span>Use this name for the next servers too. Untick it to give this server its own user.</span>
            </label>
            <p className="set-desc">Check the server first: iAgentHub signs in once with the account from Remote Desktop Manager and only reads what system it is. Nothing changes yet.</p>
          </>
        )}
        {plan && (
          <>
            <p className="ap-who">
              {action === 'create' ? (
                <>
                  {sys}, signed in {plan.system === 'windows' ? 'as an administrator' : plan.root ? 'as root' : 'with sudo (iAgentHub gives sudo the password from Remote Desktop Manager; it is not in the commands)'}. These commands run once on <b>{plan.entryName}</b>, in this order:
                </>
              ) : (
                <>
                  These commands run once on <b>{plan.entryName}</b>:
                </>
              )}
            </p>
            {plan.untested && <p className="ap-notread">{plan.untested}</p>}
            {plan.steps.map((s, i) => (
              <div key={i}>
                <div className="ap-label">{s.title}</div>
                <pre className="ap-cmd">{s.script}</pre>
              </div>
            ))}
            <p className="set-desc">
              {action === 'create'
                ? plan.system === 'windows'
                  ? `Then iAgentHub signs in as ${plan.user} over WinRM to check it is not an administrator. If that does not work, it removes the user again. Nothing is restarted.`
                  : `Then iAgentHub signs in as ${plan.user} with the new key to check it is not root. If that does not work, it takes the key away again. Nothing is restarted.`
                : plan.system === 'windows'
                  ? 'Only the user iAgentHub made from this computer is removed. Nothing is restarted.'
                  : `The user stays while another computer still has a key for it. Nothing is restarted.`}
            </p>
          </>
        )}
        {error && <div className="git-error">{error}</div>}
      </div>
      <div className="ap-actions">
        <button className="btn ghost" disabled={!!busy} onClick={onClose}>
          Cancel
        </button>
        {action === 'create' && !plan ? (
          <button className="btn primary" disabled={!!busy || !user.trim()} onClick={() => void load(user.trim())}>
            {busy === 'check' ? 'Checking…' : 'Check the server'}
          </button>
        ) : (
          <button className={`btn ${action === 'remove' ? 'danger' : 'primary'}`} disabled={!!busy || !plan} onClick={() => void apply()}>
            {busy === 'apply' ? (action === 'create' ? 'Making…' : 'Removing…') : action === 'create' ? 'Make the account' : 'Remove'}
          </button>
        )}
      </div>
    </Modal>
  );
}

function left(until: number): string {
  if (until === 0) return 'one command';
  const m = Math.max(0, Math.round((until - Date.now()) / 60_000));
  return m >= 60 ? `${Math.floor(m / 60)} h ${m % 60} min left` : `${m} min left`;
}

/** A Windows server, reached with PowerShell over WinRM (as in the main process). */
const isWin = (e: AccessEntry) => /^RDP|PowerShell|WinRM/i.test(String(e.type ?? ''));

function kindLabel(e: AccessEntry): string {
  if (e.type === 'SSHShell') return `SSH ${e.host}${e.port ? ':' + e.port : ''}`;
  if (e.type === 'WebBrowser') return `Web ${e.host}${e.port ? ':' + e.port : ''}`;
  if (isWin(e)) return `Windows ${e.host}`;
  return `${e.type} ${e.host}`;
}

/** Keeps the access state in step with the main process. Updates without the server list keep the list already here. */
export function useAccess(): [AccessState | null, (s: AccessState) => void] {
  const [st, setRaw] = useState<AccessState | null>(null);
  const setSt = useCallback((s: AccessState) => setRaw((prev) => (s.entries === undefined ? { ...s, entries: prev?.entries ?? null, accounts: prev?.accounts } : s)), []);
  useEffect(() => hub.onAccess(setSt), [setSt]);
  return [st, setSt];
}

/** Settings → Server access. */
const SOURCES: { kind: AccessSource['kind']; label: string; desc: string }[] = [
  { kind: 'rdm', label: 'Remote Desktop Manager on this computer', desc: 'As before: the servers and sign-ins of the data source Remote Desktop Manager uses here.' },
  {
    kind: 'dvls',
    label: 'Devolutions Server',
    desc: "Your organisation's Devolutions Server. You sign in in your browser, with two-factor sign-in, and iAgentHub sees the servers you see. Remote Desktop Manager does not have to be installed here.",
  },
];

type Inspect = Awaited<ReturnType<typeof hub.accessInspectSource>>;

/** Where the servers come from: Remote Desktop Manager here (the default), or a Devolutions Server. */
function SourcePicker({ st, busy, act }: { st: AccessState; busy: string | null; act: (label: string, fn: () => Promise<AccessState | void>) => Promise<void> }) {
  const cur = st.source ?? { kind: 'rdm' };
  const [kind, setKind] = useState<AccessSource['kind']>(cur.kind);
  const [url, setUrl] = useState(cur.url ?? '');
  const [again, setAgain] = useState(false);
  const [inspect, setInspect] = useState<Inspect | null>(null);
  useEffect(() => {
    setKind(cur.kind);
    setUrl(cur.url ?? '');
    setAgain(false);
  }, [cur.kind, cur.url]);

  const connected = kind === 'dvls' && cur.kind === 'dvls';
  const signing = st.signIn;
  const connect = () =>
    act('source', async () => {
      const r = await hub.accessSetSource({ kind: 'dvls', url });
      // The same address again changes nothing the form watches, so it is closed here.
      setAgain(false);
      return r;
    });

  return (
    <div className="access-source">
      {st.hubGone && <p className="git-error">Devolutions Hub is no longer supported, so the connection and its key were removed from this computer. Choose where the servers come from.</p>}
      <div className="sig-modes">
        {SOURCES.map((o) => (
          <label key={o.kind} className={kind === o.kind ? 'on' : ''}>
            <input type="radio" name="access-source" checked={kind === o.kind} onChange={() => setKind(o.kind)} disabled={!!busy} />
            <span>
              <b>
                {o.label}
                {cur.kind === o.kind && <span className="badge ok">In use</span>}
              </b>
              <small>{o.desc}</small>
            </span>
          </label>
        ))}
      </div>

      {kind === 'rdm' && cur.kind !== 'rdm' && (
        <div className="access-source-form">
          <p className="set-desc">You are signed out of Devolutions Server here; your ticked servers stay ticked.</p>
          <button className="btn small primary" disabled={!!busy} onClick={() => void act('source', () => hub.accessSetSource({ kind: 'rdm' }))}>
            {busy === 'source' ? 'Switching…' : 'Use Remote Desktop Manager again'}
          </button>
        </div>
      )}

      {kind === 'dvls' && signing && (
        <div className="access-source-form" role="status">
          <div className="set-title">Finish signing in in your browser</div>
          <div className="set-desc">
            The sign-in page of {signing.url} is open there. Sign in as always, with your second factor, and confirm if it asks whether it is you. iAgentHub goes on by itself.
          </div>
          <div className="access-source-actions">
            {signing.link && (
              <button className="btn small primary" onClick={() => void hub.openExternal(signing.link!)}>
                Open the sign-in page
              </button>
            )}
            <button className="btn small ghost" onClick={() => void hub.accessCancelSignIn()}>
              Cancel
            </button>
          </div>
        </div>
      )}

      {connected && !again && !signing && (
        <div className="access-source-form">
          <div className="set-title">{cur.signedIn ? `Signed in to ${cur.url}` : `Not signed in to ${cur.url}`}</div>
          <div className="set-desc">
            {cur.signedIn
              ? 'The sign-in lasts while iAgentHub runs, or until the server ends it. iAgentHub keeps no password.'
              : 'Agents can not use its servers until you sign in. iAgentHub does not open your browser by itself.'}
          </div>
          <div className="access-source-actions">
            {cur.signedIn ? (
              <button className="btn small" disabled={!!busy} onClick={() => void act('reload', () => hub.access(true))}>
                {busy === 'reload' ? 'Reading…' : 'Read the list again'}
              </button>
            ) : (
              <button className="btn small primary" disabled={!!busy} onClick={() => void connect()}>
                Sign in in the browser
              </button>
            )}
            <button className="btn small ghost" disabled={!!busy} onClick={() => setAgain(true)}>
              {cur.signedIn ? 'Sign in again or change the address' : 'Change the address'}
            </button>
            <button
              className="btn small ghost"
              disabled={!!busy || !cur.signedIn}
              title="Shows which fields Devolutions returns for one entry, without their values"
              onClick={() =>
                void act('inspect', async () => {
                  setInspect(await hub.accessInspectSource());
                })
              }
            >
              {busy === 'inspect' ? 'Checking…' : 'Check the fields'}
            </button>
          </div>
        </div>
      )}

      {kind === 'dvls' && (!connected || again) && !signing && (
        <div className="access-source-form">
          <div className="set-desc">
            Enter only the address you use in Remote Desktop Manager. Your browser opens the sign-in page of that server; the password and the second factor stay there. iAgentHub then sees the same vaults and entries as
            you. Agents still get only the servers you tick or put in a rule below, and never a password.
          </div>
          <div className="field">
            <input placeholder="Address, for example https://dvls.example.com" aria-label="Address of the Devolutions Server" value={url} onChange={(e) => setUrl(e.target.value)} spellCheck={false} />
          </div>
          <div className="access-source-actions">
            <button className="btn small primary" disabled={!!busy || !url.trim()} onClick={() => void connect()}>
              Sign in in the browser
            </button>
            {again && (
              <button className="btn small ghost" disabled={!!busy} onClick={() => (setAgain(false), setUrl(cur.url ?? ''))}>
                Cancel
              </button>
            )}
          </div>
          <p className="set-desc">Only when the sign-in worked and the list was read does iAgentHub switch to it. If the list stays empty, Check the fields shows what came back.</p>
        </div>
      )}

      {inspect && (
        <div className="access-inspect">
          {inspect.ok ? (
            <>
              <div className="set-title">
                {inspect.count ?? 0} servers read. Address found: {inspect.found?.host ? 'yes' : 'no'}. User name found: {inspect.found?.user ? 'yes' : 'no'}.
              </div>
              <div className="set-desc">Field names only, no values. Share them if the list or the sign-in does not work.</div>
              <pre className="setup-log">
                {['In the list:', ...(inspect.listFields ?? []), '', 'In the entry:', ...(inspect.entryFields ?? []), ...(inspect.secretFields?.length ? ['', 'In the sign-in data:', ...inspect.secretFields] : [])].join('\n')}
              </pre>
            </>
          ) : (
            <div className="git-error">{inspect.error}</div>
          )}
        </div>
      )}
    </div>
  );
}

export function AccessPanel({ prefs, onPrefs }: { prefs: Prefs; onPrefs: (p: Partial<Prefs>) => void }) {
  const [st, setSt] = useAccess();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [filter, setFilter] = useState('');
  const [ready, setReady] = useState(false);
  const [log, setLog] = useState<string[]>([]);
  const [, tick] = useState(0);
  const logRef = useRef<HTMLPreElement>(null);
  // A paired main computer whose servers the agents here use when this one has none.
  const [mainPc, setMainPc] = useState<string[]>([]);
  useEffect(() => {
    const pick = (d: DevicesState) => setMainPc(d.peers.filter((p) => p.online && p.useServices && p.servesHere?.access).map((p) => p.name));
    void hub.devices().then(pick).catch(() => {});
    return hub.onDevices(pick);
  }, []);

  useEffect(() => {
    void hub
      .access()
      .then((s) => {
        setSt(s);
        setReady(true);
      })
      .catch((e) => setError(errorText(e)));
    const off = hub.onSetupLog((l) => !l.startsWith('CODE:') && setLog((x) => [...x.slice(-300), l]));
    const t = setInterval(() => tick((x) => x + 1), 30_000);
    return () => {
      off();
      clearInterval(t);
    };
  }, [setSt]);

  useEffect(() => {
    logRef.current?.scrollTo({ top: logRef.current.scrollHeight });
  }, [log]);

  const act = async (label: string, fn: () => Promise<AccessState | void>) => {
    setBusy(label);
    setError('');
    try {
      const r = await fn();
      if (r) setSt(r);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(null);
    }
  };
  const remote = !!st && st.source?.kind !== undefined && st.source.kind !== 'rdm';

  const allowed = useMemo(() => new Set(st?.allowed ?? []), [st]);
  const all = useMemo(() => (st?.entries ?? []).filter((e) => e.type !== 'Credential'), [st?.entries]);
  const byId = useMemo(() => new Map(all.map((e) => [e.id, e])), [all]);
  // Ticked servers first; the rest is found by searching or by opening a folder, so a long list never draws at once.
  const listed = useMemo(
    () =>
      (st?.allowed ?? [])
        .map((id) => byId.get(id) ?? { id, name: st?.known?.[id]?.name ?? (st?.entries ? 'Unknown server' : 'Name not read yet'), type: '', group: st?.known?.[id]?.group ?? '', host: '', port: 0, url: '', missing: true })
        .sort((a, b) => byName(a.group, b.group) || byName(a.name, b.name)),
    [st?.allowed, st?.known, st?.entries, byId],
  );
  const q = filter.trim().toLowerCase();
  const found = useMemo(() => {
    const pick = <T extends { name: string }>(list: T[], rest: (x: T) => string) => {
      const best: T[] = [];
      const other: T[] = [];
      if (q) for (const x of list) { const f = fits(q, x.name, rest(x)); if (f) (f === 2 ? best : other).push(x); }
      // Two or three letters: only names with a word that starts with them, so RO does not bring every "proxmox".
      const hide = q.length <= 3 && best.length > 0 ? other.length : 0;
      const hits = hide ? best : [...best, ...other];
      return { items: hits.slice(0, SHOW_FOUND), more: Math.max(0, hits.length - SHOW_FOUND), inside: hide, names: best.map((x) => x.name) };
    };
    return { servers: pick(all.filter((e) => !allowed.has(e.id)), (e) => `${e.host} ${e.group}`), accounts: pick(st?.accounts ?? [], (a) => `${a.group} ${a.tags ?? ''}`) };
  }, [all, q, allowed, st?.accounts]);
  /** The ticked ones that fit what was typed. */
  const ticked = useMemo(() => (q ? listed.filter((e) => fits(q, e.name, `${e.host} ${e.group}`)) : listed), [listed, q]);
  const accountMark = useMemo(() => (q && found.accounts.names.length ? markFrom(q, found.accounts.names) : ''), [q, found.accounts.names]);
  const accountHits = useMemo(() => (accountMark ? (st?.accounts ?? []).filter((a) => marked(a, { kind: 'name', value: accountMark })) : []), [accountMark, st?.accounts]);
  const [newRule, setNewRule] = useState<Partial<AccessRule> | null>(null);
  const folders = useMemo(() => {
    const m = new Map<string, { total: number; on: number }>();
    for (const e of all) {
      const g = e.group || 'No folder';
      const c = m.get(g) ?? { total: 0, on: 0 };
      c.total++;
      if (allowed.has(e.id)) c.on++;
      m.set(g, c);
    }
    return [...m.entries()].sort((a, b) => byName(a[0], b[0]));
  }, [all, allowed]);
  const [openFolder, setOpenFolder] = useState<string | null>(null);
  const [folderAll, setFolderAll] = useState(false);
  const inFolder = useMemo(() => (openFolder === null ? [] : all.filter((e) => (e.group || 'No folder') === openFolder)), [all, openFolder]);

  const setAllowed = (ids: string[], read?: string[]) => void act('allow', () => hub.accessSetAllowed(ids, read));
  const setAgents = (id: string, a: AgentKind[]) => void act('agents', () => hub.accessSetAgents(id, a));
  const setMode = (id: string, m: AccessMode) => void act('mode', () => hub.accessSetMode(id, m));
  const [roFor, setRoFor] = useState<{ entry: AccessEntry; action: 'create' | 'remove' } | null>(null);
  const [timeGrantOpen, setTimeGrantOpen] = useState(false);
  /** The computer that was asked to share its read-only accounts. */
  const [askedThere, setAskedThere] = useState('');
  const codexServers = (st?.allowed ?? []).filter((id) => st?.agents?.[id]?.includes('codex')).length;
  const toggle = (id: string, on: boolean) => setAllowed(on ? [...allowed, id] : [...allowed].filter((x) => x !== id));
  const toggleGroup = (items: AccessEntry[], on: boolean) => {
    const ids = new Set(allowed);
    for (const e of items) on ? ids.add(e.id) : ids.delete(e.id);
    setAllowed([...ids]);
  };
  /** Where its read-only account is from, or why reading asks. */
  const reading = (e: AccessEntry) => {
    const ro = st?.ro?.[e.id];
    const there = st?.roThere?.[e.id];
    if (ro) return ro.from ? `read-only account from ${ro.from}` : 'read-only account made here';
    if (there?.locked) return `the read-only account is on ${there.name}, which can not unlock its key now`;
    if (there) return `reading ${st?.modes?.[e.id] === 'ask' ? 'asks: its' : 'uses the full account: the read-only'} account is on ${there.name}, not shared yet`;
    return (st?.modes?.[e.id] ?? 'ask') === 'ask' ? 'reading asks: no read-only account' : 'no read-only account';
  };
  const row = (e: AccessEntry & { missing?: boolean }, withFolder = false) => (
    <label key={e.id} className={`access-entry ${allowed.has(e.id) ? 'on' : ''}`}>
      <input type="checkbox" checked={allowed.has(e.id)} onChange={(ev) => toggle(e.id, ev.target.checked)} />
      <span className="access-name">
        {e.name}
        {withFolder && e.group ? <span className="access-folder"> · {e.group}</span> : null}
        {allowed.has(e.id) && !e.missing ? <span className="access-reading" title={reading(e)}>{reading(e)}</span> : null}
      </span>
      <span className="access-host" title={e.missing ? e.id : undefined}>{!e.missing ? kindLabel(e) : st?.entries ? `Not in ${st.dataSource ? `“${st.dataSource}”` : remote ? 'the server list' : 'Remote Desktop Manager'}` : ready ? 'List not read' : 'Reading…'}</span>
      {allowed.has(e.id) ? <ServerAgents value={st?.agents?.[e.id] ?? ['claude']} onChange={(a) => setAgents(e.id, a)} disabled={!!busy} /> : <span />}
      {allowed.has(e.id) ? <ServerMode value={st?.modes?.[e.id] ?? 'ask'} onChange={(m) => setMode(e.id, m)} disabled={!!busy} /> : <span />}
      {allowed.has(e.id) && !e.missing && (e.type === 'SSHShell' || e.type === 'WebBrowser' || isWin(e) || remote) ? (
        st?.ro?.[e.id] ? (
          <button
            type="button"
            className="ro-chip on"
            title={`Read-only account: reading commands run as ${st.ro[e.id].user}${st.ro[e.id].api ? ', and web API reads with its read-only token' : ''}, without asking, also on Ask. The server itself refuses changes from it. Changes run with the account from Remote Desktop Manager and ask you. ${st.ro[e.id].from ? `Made on ${st.ro[e.id].from}, which shares it with this computer; remove it there.` : `The ${st.ro[e.id].system === 'windows' ? 'password' : 'key'} is on this computer, and on the ones you share it with in Settings → Devices. Click to remove it.`}`}
            onClick={(ev) => {
              ev.preventDefault();
              if (!st.ro[e.id].from) setRoFor({ entry: e, action: 'remove' });
            }}
          >
            {st.ro[e.id].user}
          </button>
        ) : st?.roThere?.[e.id] ? (
          <button
            type="button"
            className="ro-chip warn"
            title={st.roThere[e.id].locked ? `${st.roThere[e.id].name} shares its read-only account on this server, but can not unlock the key now. iAgentHub asks again every minute; no second one is made.` : `${st.roThere[e.id].name} already made a read-only account on this server. This asks there whether this computer may use it; no second one is made.`}
            disabled={!!busy || st.roThere[e.id].locked}
            onClick={(ev) => {
              ev.preventDefault();
              const there = st.roThere[e.id];
              void act('ro-please', async () => {
                await hub.devicesPleaseShareAccounts(there.peer);
                setAskedThere(there.name);
              });
            }}
          >
            {st.roThere[e.id].locked ? `Locked on ${st.roThere[e.id].name}` : `Use the account from ${st.roThere[e.id].name}`}
          </button>
        ) : (
          <button
            type="button"
            className={`ro-chip ${st?.modes?.[e.id] === 'read' ? 'warn' : ''}`}
            title={
              st?.modes?.[e.id] === 'read'
                ? "No read-only account yet: on Read, reading commands run with the account from Remote Desktop Manager, so only iAgentHub's check of the command protects this server. Make a read-only account so the server refuses changes itself."
                : isWin(e)
                  ? 'No read-only account yet. Make a local user that is not an administrator, for reading commands, with a password kept on this computer. You see every step before it runs.'
                  : 'No read-only account yet. Make a user without sudo that may read logs, for reading commands, with a key kept on this computer. You see every step before it runs.'
            }
            disabled={!!busy}
            onClick={(ev) => {
              ev.preventDefault();
              setRoFor({ entry: e, action: 'create' });
            }}
          >
            Make read-only account
          </button>
        )
      ) : (
        <span />
      )}
      {e.missing || remote ? (
        <span />
      ) : (
        <button
          type="button"
          className="btn small ghost"
          title="Open this entry in Remote Desktop Manager"
          onClick={(ev) => {
            ev.preventDefault();
            void act('open', () => hub.accessOpenInRdm(e.id));
          }}
        >
          Open in RDM
        </button>
      )}
    </label>
  );

  const parts: { key: AccessPart; label: string; ok: boolean; info: string; why: string }[] = st && ready
    ? [
        ...(st.rdmApp === null || remote
          ? []
          : [
              {
                key: 'rdm' as const,
                label: 'Remote Desktop Manager',
                ok: st.rdmApp,
                info: 'Installed',
                why: 'The program that keeps your servers and their sign-ins. After installing, open it once so it creates its data source.',
              },
            ]),
        {
          key: 'pwsh',
          label: 'PowerShell 7',
          ok: !!st.pwsh && !st.pwshOld,
          info: st.pwsh ?? '',
          why: st.pwshOld ? `Version ${st.pwshOld} is here, but the module needs 7.6 or later.` : remote ? 'The Devolutions module needs it.' : 'The Remote Desktop Manager module needs it.',
        },
        {
          key: 'module',
          label: remote ? 'Devolutions module' : 'Remote Desktop Manager module',
          ok: st.module,
          info: st.dataSource ? (remote ? `Connected to ${st.dataSource}` : `Connected to the data source "${st.dataSource}"`) : 'Devolutions.PowerShell',
          why: 'Reads your server list and hands the saved sign-in to the connection.',
        },
        { key: 'poshSsh', label: 'SSH module', ok: st.poshSsh, info: 'Posh-SSH', why: 'Runs commands on servers over SSH.' },
        ...(st.winRm === null ? [] : [{ key: 'winRm' as const, label: 'Windows server module', ok: st.winRm, info: 'PSWSMan', why: 'Runs commands on Windows servers (WinRM) from this computer.' }]),
      ]
    : [];
  const missing = parts.filter((p) => !p.ok).length;

  return (
    <div className="setup access">
      {mainPc.length > 0 && (
        <p className="set-desc dev-main">
          {mainPc.join(', ')} lets the agents here use its servers. A server that is ticked only there runs there; you approve it here, there or in Telegram. Passwords stay there.
        </p>
      )}
      <p className="set-desc">
        Claude Code, and Codex if you allow it, can run commands on servers saved in Remote Desktop Manager (or, if you choose, a Devolutions Server) without seeing their passwords. You choose which servers they may ask for. Each time an instance needs one, iAgentHub
        asks you, and you allow it for one command or for a limited time. iAgentHub takes the sign-in from Remote Desktop Manager and passes it to the connection; the agent only gets the output.
      </p>

      <h3 className="setup-h">A server you tick is for</h3>
      <AgentScope
        value={prefs.accessAgents ?? ['claude']}
        onChange={(v) => onPrefs({ accessAgents: v })}
        codexNote="Codex has no hooks in iAgentHub, so iAgentHub can not stop it from reading Remote Desktop Manager's or iAgentHub's own files by itself. It is told not to, and every server still needs your OK. Allow Codex only servers you trust it with."
        geminiNote="Gemini runs with iAgentHub's hooks, so the same rules as for Claude apply: it can not read Remote Desktop Manager's or iAgentHub's own files, and every server still needs your OK."
      />
      <p className="set-desc">
        Each ticked server below has its own choice: Claude, Codex, Gemini, or any of them. This is only what a server you tick starts with. An agent with no server gets no access at all; instances started before a change pick it up when they start again.
      </p>

      <h3 className="setup-h">What this needs</h3>
      {!ready && <p className="set-desc">Reading Remote Desktop Manager…</p>}
      {st && missing > 1 && (
        <div className="tool-row missing">
          <span className="tool-dot" />
          <div className="tool-text">
            <div className="set-title">Everything for {st.system}</div>
            <div className="set-desc">Installs the {missing} missing parts below one after the other, in the versions for this computer.</div>
          </div>
          <button className="btn small primary" disabled={!!busy} onClick={() => void act('all', () => hub.accessInstall('all'))}>
            {busy === 'all' ? 'Installing…' : 'Install all'}
          </button>
        </div>
      )}
      {parts.map((p) => (
        <div key={p.key} className={`tool-row ${p.ok ? 'ok' : 'missing'}`}>
          <span className="tool-dot" />
          <div className="tool-text">
            <div className="set-title">
              {p.label} {p.ok ? <span className="badge ok">Ready</span> : <span className="badge warn">Missing</span>}
            </div>
            <div className="set-desc">{p.ok ? p.info : p.why}</div>
          </div>
          {!p.ok && (
            <button className="btn small primary" disabled={!!busy || (p.key !== 'pwsh' && p.key !== 'rdm' && (!st?.pwsh || !!st.pwshOld))} onClick={() => void act(p.key, () => hub.accessInstall(p.key))}>
              {busy === p.key ? 'Installing…' : 'Install'}
            </button>
          )}
        </div>
      ))}
      {st?.error && st.pwsh && <div className="git-error">{st.error}</div>}

      <h3 className="setup-h">Where the servers come from</h3>
      {st && ready && <SourcePicker st={st} busy={busy} act={act} />}

      <h3 className="setup-h">Allowed now</h3>
      {st && st.grants.length === 0 && <p className="set-desc">No instance may use a server right now.</p>}
      {st?.grants.map((g) => (
        <div key={g.id} className="tool-row ok">
          <span className="tool-dot" />
          <div className="tool-text">
            <div className="set-title">{g.entryName}</div>
            <div className="set-desc">
              {g.instance} · {left(g.until)}
            </div>
          </div>
          <button className="btn small" onClick={() => void act('revoke', () => hub.accessRevoke(g.id))}>
            End now
          </button>
        </div>
      ))}
      {st && st.grants.length > 1 && (
        <div className="access-actions">
          <button className="btn small ghost" onClick={() => void act('revoke', () => hub.accessRevoke('all'))}>
            End all
          </button>
        </div>
      )}

      <div className="access-head">
        <h3 className="setup-h">Times approved for changes</h3>
        <button className="btn small ghost" disabled={!!busy || !listed.length} onClick={() => setTimeGrantOpen(true)}>
          Approve a time…
        </button>
      </div>
      {st && (st.timeGrants ?? []).length === 0 && <p className="set-desc">None. For updates at night, approve a time ahead: changes then run without asking in it, and only in it.</p>}
      {st?.timeGrants?.map((t) => {
        const now = Date.now();
        const names = t.entryIds.map((id) => byId.get(id)?.name ?? id).join(', ');
        return (
          <div key={t.id} className={`tool-row ${t.start <= now ? 'ok' : ''}`}>
            <span className="tool-dot" />
            <div className="tool-text">
              <div className="set-title">
                {dayLabel(t.start)}, {timeLabel(t.start)} to {timeLabel(t.end)}
                {t.start <= now ? ' (now)' : ''}
              </div>
              <div className="set-desc">
                {names} · {t.scheduleId ? `only the scheduled task “${t.scheduleName ?? ''}”` : `any ${AGENT_LABEL[t.agent]} instance`}
                {t.snapshots?.length
                  ? t.snapOff
                    ? ' · snapshots off'
                    : ` · snapshot of ${t.snapshots.map((x) => `${x.serverName} (VM ${x.vmid} on ${x.pveName}${(t.taken ?? []).includes(x.serverId) ? ', made' : ''})`).join(', ')}`
                  : ''}
                {t.noSnapshot?.length ? ` · no snapshot for ${t.noSnapshot.join(', ')} (no VM found on a Proxmox host on the list)` : ''}
              </div>
            </div>
            {!!t.snapshots?.length && (
              <button
                className="btn small ghost"
                disabled={!!busy}
                title={t.snapOff ? 'Make a snapshot before the first change on each VM in this time' : 'No snapshots in this time; snapshots already made stay'}
                onClick={() => void act('timegrant', () => hub.accessTimeGrantSnapshots(t.id, !!t.snapOff))}
              >
                {t.snapOff ? 'Snapshots on' : 'Snapshots off'}
              </button>
            )}
            <button className="btn small" disabled={!!busy} onClick={() => void act('timegrant', () => hub.accessRemoveTimeGrant(t.id))}>
              Take back
            </button>
          </div>
        );
      })}
      {timeGrantOpen && st && <TimeGrantDialog st={st} servers={listed.filter((e) => !(e as { missing?: boolean }).missing)} onClose={() => setTimeGrantOpen(false)} onState={setSt} />}

      <div className="access-head">
        <h3 className="setup-h">Servers the agents may ask for</h3>
        <button className="btn small ghost" disabled={!!busy || !st?.module} onClick={() => void act('reload', () => hub.access(true))}>
          {busy === 'reload' ? 'Reading…' : 'Read the list again'}
        </button>
      </div>
      <p className="set-desc">Ticking a server does not allow anything yet; iAgentHub still asks you every time. Next to each ticked server you choose three things:</p>
      <div className="access-legend">
        <div>
          <b>Who may ask</b>
          <span>Claude Code, Codex or both.</span>
        </div>
        <div>
          <b>Runs without asking</b>
          <span>
            <i>Ask</i>: nothing, every command waits for your OK. <i>Read</i>: commands iAgentHub can tell only read (cat, grep, journalctl, systemctl status, apt
            list, docker ps, GET calls of the API); anything else asks. <i>Read &amp; write</i>: everything. Without a read-only account, all of them run with the
            account from Remote Desktop Manager.
          </span>
        </div>
        <div>
          <b>Read-only account</b>
          <span>
            A separate user iAgentHub makes on the server, for example <i>iagenthub-ro</i>: no sudo, not an administrator, or a read-only token on Proxmox. When a
            server has one (green), reading always runs as that user without asking, also on <i>Ask</i>, and the server itself refuses any change from it. Changes
            still run with the account from Remote Desktop Manager and ask you. So with a read-only account, <i>Ask</i> and <i>Read</i> do the same. The safe
            choice: <i>Ask</i> with a read-only account.
          </span>
        </div>
        <div>
          <b>Times for changes</b>
          <span>
            In a time you approve below, or one a chat asks you for (for example updates tonight at 02:00), changes on those servers run without asking: only
            for that scheduled task or instance, only in that time. Before and after it, everything is as set here.
          </span>
        </div>
      </div>
      {codexServers > 0 && !(prefs.accessAgents ?? ['claude']).includes('codex') && (
        <p className="agent-scope-note">
          Codex may ask for {codexServers} {codexServers === 1 ? 'server' : 'servers'}. Codex has no hooks in iAgentHub, so it is only told not to read Remote Desktop Manager's or iAgentHub's own files; every server still needs your OK.
        </p>
      )}
      {st?.module && ready && !st.entries && !(remote && !st.source.signedIn) && (
        <div className="git-error">
          The list could not be read from {remote ? st.dataSource || 'Devolutions Server' : 'Remote Desktop Manager'}{st.error ? `: ${st.error}` : '.'} Your ticked servers are kept. {remote ? '' : 'Open Remote Desktop Manager, unlock it or sign in there if it asks, then '}
          {remote ? 'Press' : 'press'} Read the list again.
        </div>
      )}
      {st?.entries && listed.length > 1 && listed.every((e) => 'missing' in e) && (
        <div className="git-error">
          None of your ticked servers is in {st.dataSource ? `“${st.dataSource}”` : 'the list'}. {remote ? '' : 'Is another data source open in Remote Desktop Manager? Choose the one with your servers there, then press Read the list again. '}They stay ticked.
        </div>
      )}
      {st?.module && st.entries && (
        <p className="set-desc access-total">
          {all.length.toLocaleString('en-GB')} {all.length === 1 ? 'server' : 'servers'} in {remote ? st.dataSource || 'Devolutions' : 'Remote Desktop Manager'}, {listed.length} on the list.
        </p>
      )}
      {st?.module && st.entries && st.entries.length > 0 && (
        <input className="search access-filter" placeholder="Find servers and accounts by name, address or folder, for example RO or RO-*" value={filter} onChange={(e) => setFilter(e.target.value)} spellCheck={false} aria-label="Find servers and accounts" />
      )}
      {listed.length === 0 ? (
        <p className="set-desc">No server is on the list yet. Find one and tick it.</p>
      ) : ticked.length > 0 ? (
        <div className="access-group">{ticked.map((e) => row(e, true))}</div>
      ) : (
        <p className="set-desc">No server on the list matches “{filter.trim()}”.</p>
      )}

      {st?.module && st.entries && st.entries.length > 0 && (
        <>
          <h3 className="setup-h">Add a server</h3>
          {q ? (
            <div className="access-group">
              {found.servers.items.length === 0 && <p className="set-desc">No server that is not on the list matches “{filter.trim()}”.</p>}
              {found.servers.items.length > 1 && found.servers.more === 0 && (
                <div className="access-found-all">
                  <button type="button" className="btn small" disabled={!!busy} onClick={() => setAllowed([...allowed, ...found.servers.items.map((e) => e.id)])}>
                    Tick all {found.servers.items.length}
                  </button>
                  <ConfirmButton
                    className="small ghost"
                    label="Tick all, reading without asking"
                    confirmLabel={`Yes, ${found.servers.items.length} servers`}
                    title="For entries that sign in with a read-only account themselves. Commands that only read run without asking, with the sign-in of each entry; anything else asks."
                    onConfirm={() => setAllowed([...allowed, ...found.servers.items.map((e) => e.id)], found.servers.items.map((e) => e.id))}
                  />
                </div>
              )}
              {found.servers.items.map((e) => row(e, true))}
              {found.servers.more > 0 && <p className="set-desc access-more">{found.servers.more.toLocaleString('en-GB')} more match. Type more of the name to narrow it down.</p>}
              {found.servers.inside > 0 && <p className="set-desc access-more">{found.servers.inside.toLocaleString('en-GB')} more have it only inside a word or in the address or folder. Type *{filter.trim()}* for all names with it.</p>}
              {found.accounts.items.length > 0 && (
                <>
                  <h3 className="setup-h">Accounts that match</h3>
                  {accountHits.length > 0 && (
                    <div className="access-found-all">
                      <button
                        type="button"
                        className="btn small"
                        disabled={!!busy}
                        onClick={() => {
                          const vaults = [...new Set(accountHits.map((x) => x.vault ?? ''))];
                          setNewRule({ vault: vaults.length > 1 ? EVERY : vaults[0], vaultName: vaults.length > 1 ? undefined : accountHits[0].vaultName, folder: '', many: true, mark: { kind: 'name', value: accountMark } });
                        }}
                      >
                        Read with the accounts named “{accountMark}” ({accountHits.length.toLocaleString('en-GB')})…
                      </button>
                      <span className="set-desc">Shows every server with the account it would get. Nothing is on before you say so.</span>
                    </div>
                  )}
                  {found.accounts.items.map((x) => (
                    <div key={x.id} className="access-account">
                      <span>{x.name}</span>
                      <span className="access-folder">{x.group || 'No folder'}</span>
                      {accountMark && !marked(x, { kind: 'name', value: accountMark }) && <span className="access-reading">not in “{accountMark}”</span>}
                    </div>
                  ))}
                  {found.accounts.more > 0 && <p className="set-desc access-more">{found.accounts.more.toLocaleString('en-GB')} more accounts match.</p>}
                </>
              )}
            </div>
          ) : (
            <div className="access-folders">
              {folders.map(([g, c]) => {
                const open = openFolder === g;
                const items = open ? inFolder : [];
                const shown = folderAll ? items : items.slice(0, SHOW_FOLDER);
                return (
                  <div key={g} className={`access-group ${open ? 'open' : ''}`}>
                    <div className="access-group-head">
                      <button
                        type="button"
                        className="access-folder-toggle"
                        aria-expanded={open}
                        onClick={() => {
                          setOpenFolder(open ? null : g);
                          setFolderAll(false);
                        }}
                      >
                        <span className="access-caret">{open ? '▾' : '▸'}</span>
                        <span>{g}</span>
                      </button>
                      <span className="access-count">
                        {c.on} of {c.total}
                      </span>
                      {open && c.total <= MAX_TICK_ALL && (
                        <button type="button" className="btn small ghost" disabled={!!busy} onClick={() => toggleGroup(items, c.on < c.total)}>
                          {c.on < c.total ? 'Tick all' : 'Untick all'}
                        </button>
                      )}
                    </div>
                    {shown.map((e) => row(e))}
                    {open && items.length > shown.length && (
                      <button type="button" className="btn small ghost access-more" onClick={() => setFolderAll(true)}>
                        Show all {items.length.toLocaleString('en-GB')}
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </>
      )}
      {st?.module && st.entries?.length === 0 && <p className="set-desc">Remote Desktop Manager has no servers in this data source.</p>}

      {newRule && st && <RuleDialog st={st} rule={newRule} look onClose={() => setNewRule(null)} onState={setSt} />}
      {st?.module && st.entries && st.entries.length > 0 && <FolderRules st={st} busy={!!busy} onState={setSt} />}

      <h3 className="setup-h">Servers that are not on the list</h3>
      <p className="set-desc">
        An agent can ask for a server that is not ticked by its exact name or address. iAgentHub then asks you whether to allow it, and can add it to the list for that agent. Agents never see the names of servers
        that are not on their list.
      </p>
      <div className="access-ask">
        <span>Who may ask this way</span>
        <ServerAgents value={st?.askUnlisted ?? []} onChange={(a) => void act('ask', () => hub.accessSetAskUnlisted(a))} disabled={!!busy || !st} label="Who may ask for servers not on the list" allowNone />
        {(st?.askUnlisted ?? []).length === 0 && <span className="set-desc">Nobody: such requests are refused.</span>}
      </div>

      {st && st.pins.length > 0 && (
        <>
          <h3 className="setup-h">Remembered server keys</h3>
          <p className="set-desc">
            The first connection remembers each server's key. If the key changes later, iAgentHub refuses to connect, because it may be a different machine. Remove a key only when you know
            the server was reinstalled.
          </p>
          {st.pins.map((p) => (
            <div key={p.key} className="access-pin">
              <span className="access-name">{p.key}</span>
              <code title={p.fp}>{p.fp.length > 28 ? p.fp.slice(0, 27) + '…' : p.fp}</code>
              <span className="access-host">{dateLabel(p.at)}</span>
              <ConfirmButton label="Remove" confirmLabel="Remove the key?" danger onConfirm={() => void act('pin', () => hub.accessForgetPin(p.key))} />
            </div>
          ))}
        </>
      )}

      <h3 className="setup-h">What the agents did</h3>
      {st && st.log.length === 0 && <p className="set-desc">Nothing yet.</p>}
      {st && st.log.length > 0 && (
        <div className="access-log">
          {st.log.slice(0, 80).map((l, i) => (
            <div key={i} className={`access-log-row r-${l.result}`}>
              <span className="access-when">{dateLabel(l.at)}</span>
              <span className="access-res">{l.result}</span>
              <span className="access-what">
                <b>{l.entryName}</b>
                {l.instance ? ` · ${l.instance}` : ''} · {l.detail}
                {l.note ? <em> ({l.note})</em> : null}
              </span>
            </div>
          ))}
        </div>
      )}

      <p className="set-desc access-note">
        This keeps Claude and Codex to what you approve. It is not a locked wall: any program running under your Windows account can open Remote Desktop Manager too. Every command is written to the list
        above.
      </p>
      {error && <div className="git-error">{error}</div>}
      {askedThere && Object.values(st?.roThere ?? {}).some((x) => x.name === askedThere) && <div className="warn">Now answer the question in the iAgentHub window on {askedThere}. After Share, the accounts are here within seconds.</div>}
      {log.length > 0 && (
        <pre className="setup-log" ref={logRef}>
          {log.join('\n')}
        </pre>
      )}
      {roFor && st && <RoDialog entry={roFor.entry} st={st} action={roFor.action} onClose={() => setRoFor(null)} onState={setSt} />}
    </div>
  );
}

/** Names with numbers in natural order (Folder 5 before Folder 49); one collator, as a list can be thousands long. */
const byName = new Intl.Collator(undefined, { numeric: true }).compare;

/** How many search results and servers of an opened folder are drawn at once. */
const SHOW_FOUND = 100;
const SHOW_FOLDER = 200;
/** Larger folders are ticked one by one, so a click never adds hundreds of servers at once. */
const MAX_TICK_ALL = 100;

const CHOICES: { id: AccessChoice; label: string }[] = [
  { id: 'once', label: 'This command only' },
  { id: '30m', label: '30 min' },
  { id: '2h', label: '2 hours' },
  { id: '8h', label: '8 hours' },
];

/** Shown over everything when an instance asks to use a server. Later hides it; the request keeps waiting behind a button in the header. */
export function AccessPrompt({ req, more, onDone, onLater }: { req: AccessRequest; more: number; onDone: (s: AccessState) => void; onLater?: () => void }) {
  const [busy, setBusy] = useState(false);
  const [keep, setKeep] = useState(true);
  const lines = req.detail.split('\n').length;
  const decide = async (c: AccessChoice) => {
    setBusy(true);
    try {
      onDone(await hub.accessDecide(req.id, c, keep));
    } finally {
      setBusy(false);
    }
  };
  const who = AGENT_LABEL[asAgent(req.agent)];
  return (
    <Modal title={req.unlisted ? `${who} asks for a server that is not on its list` : `${who} asks to use a server`} onClose={() => (onLater ? onLater() : void decide('deny'))} className="access-prompt">
      <div className="ap-body">
        <p className="ap-who">
          <b>{req.instance}</b> ({who}) wants to {req.kind === 'ssh' ? 'run a command over SSH on' : req.kind === 'ps' ? 'run a PowerShell command on' : 'call the web API of'}
        </p>
        <div className="ap-server">
          <span className="ap-name">{req.entryName}</span>
          <span className="ap-host">{req.host}</span>
        </div>
        {req.unlisted && !req.inRule && (
          <label className="ap-keep">
            <input type="checkbox" checked={keep} onChange={(e) => setKeep(e.target.checked)} />
            <span>
              Also add it to the list for {who}, so it can ask for it again. Without this, only what you allow now is allowed.
            </span>
          </label>
        )}
        {req.exact && (
          <p className="ap-notread">
            A workflow filled results of other steps into this command, so only this exact command can be allowed. Read it before you allow it.
          </p>
        )}
        {req.notReadOnly && (
          <p className="ap-notread">
            This server runs reading commands without asking, but this one is not only reading: <b>{req.notReadOnly}</b>.
          </p>
        )}
        <div className="ap-label">{req.kind === 'api' ? 'First request' : 'First command'}</div>
        <pre className="ap-cmd">{visible(req.detail)}</pre>
        {(lines > 8 || req.detail.length > 900) && (
          <p className="set-desc ap-long">
            {lines} {lines === 1 ? 'line' : 'lines'}, {req.detail.length.toLocaleString('en-GB')} characters. Scroll to read all of it.
          </p>
        )}
        <p className="set-desc">
          The password stays in Remote Desktop Manager; {who} only sees the output. While allowed, this instance can run any command on this server, and each one is written to Settings → Server
          access.
        </p>
        {more > 0 && <p className="set-desc">{more === 1 ? 'One more request is waiting.' : `${more} more requests are waiting.`}</p>}
        {onLater && <p className="set-desc">Later keeps {who} waiting: answer it any time with Approval waiting at the top.</p>}
      </div>
      <div className="ap-actions">
        <button className="btn danger" disabled={busy} onClick={() => void decide('deny')}>
          Don't allow
        </button>
        {onLater && (
          <button className="btn ghost" disabled={busy} onClick={onLater}>
            Later
          </button>
        )}
        <span className="ap-allow">Allow:</span>
        {(req.exact ? CHOICES.slice(0, 1) : CHOICES).map((c) => (
          <button key={c.id} className={`btn ${c.id === 'once' ? 'primary' : ''}`} disabled={busy} onClick={() => void decide(c.id)}>
            {c.label}
          </button>
        ))}
      </div>
    </Modal>
  );
}
