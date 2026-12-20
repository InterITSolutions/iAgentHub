import { useEffect, useState } from 'react';
import type { AgentKind, IMonitoringConnection, IMonitoringState, IMonitoringWatch, Prefs, Schedule } from '../shared/types';
import { ServerAgents } from './Access';
import { useCodexState } from './Agents';
import { errorText, hub } from './api';
import { blank, ScheduleEditor } from './Extras';
import { ConfirmButton } from './ui';
import { dateLabel } from './util';
import { AGENT_KINDS, AGENT_LABEL, asAgent } from '../shared/agents';

/**
 * Looking into problems by itself: iAgentHub reads iMonitoring now and then, and a new problem (a device at or above a
 * risk score, critical risk, or a critical alarm) opens a chat that looks into it, reading only.
 */
function WatchBox({ c, folder, onSave, busy }: { c: IMonitoringConnection; folder: string; busy: boolean; onSave: (w: IMonitoringWatch) => Promise<boolean> }) {
  const start = (): IMonitoringWatch => c.watch ?? { on: false, agent: c.agents[0] ?? 'claude', minRisk: 70, alarms: true, folder, every: 15 };
  const [w, setW] = useState<IMonitoringWatch>(start);
  const [open, setOpen] = useState(false);
  useEffect(() => setW(start()), [c.watch]); // eslint-disable-line react-hooks/exhaustive-deps
  const set = (p: Partial<IMonitoringWatch>) => setW((x) => ({ ...x, ...p }));
  const name = (a: AgentKind) => AGENT_LABEL[a];
  return (
    <div className="mon-watch">
      <div className="mon-watch-head">
        <span>
          <b>Look into new problems by itself:</b> {c.watch?.on ? `on, every ${c.watch.every} minutes, ${name(c.watch.agent)}` : 'off'}
          {c.watch?.on && c.watchedAt ? ` · last look ${dateLabel(c.watchedAt)}${c.watchNote ? `: ${c.watchNote}` : ''}` : ''}
        </span>
        <button className="btn small ghost" onClick={() => setOpen((o) => !o)}>
          {open ? 'Close' : c.watch?.on ? 'Change' : 'Set up'}
        </button>
      </div>
      {open && (
        <div className="mon-watch-form">
          <p className="set-desc">
            iAgentHub reads iMonitoring every few minutes (only reading). When a device reaches the risk score below or critical risk, or a critical alarm comes, a chat opens and
            looks into it: in iMonitoring and on the server, with reading commands only. It tells you what is wrong and what to do, and offers to plan the fix as a maintenance time
            that you approve. Each problem is looked into once.
          </p>
          <label className="check">
            <input type="checkbox" checked={w.on} onChange={(e) => set({ on: e.target.checked })} />
            <span>Look into new problems by itself</span>
          </label>
          <div className="mon-watch-grid">
            <label className="field">
              <span>Who looks</span>
              <select value={w.agent} onChange={(e) => set({ agent: e.target.value as AgentKind })}>
                {AGENT_KINDS.map((a) => (
                  <option key={a} value={a} disabled={!c.agents.includes(a)}>
                    {name(a)}
                    {c.agents.includes(a) ? '' : ' (may not read this tenant)'}
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              <span>Risk score from</span>
              <input type="number" min={1} max={100} value={w.minRisk} onChange={(e) => set({ minRisk: Number(e.target.value) })} />
            </label>
            <label className="field">
              <span>How often</span>
              <select value={w.every} onChange={(e) => set({ every: Number(e.target.value) })}>
                {[15, 30, 60, 120, 240].map((m) => (
                  <option key={m} value={m}>
                    every {m < 60 ? `${m} minutes` : `${m / 60} hour${m > 60 ? 's' : ''}`}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <label className="check">
            <input type="checkbox" checked={w.alarms} onChange={(e) => set({ alarms: e.target.checked })} />
            <span>Critical alarms too (warnings do not count)</span>
          </label>
          <label className="check">
            <input type="checkbox" checked={w.group !== false} onChange={(e) => set({ group: e.target.checked })} />
            <span>
              One chat per incident
              <small>New problems that come while a chat still looks into earlier ones (up to 12 hours) go into that chat, so there is one chat and one report instead of a new chat at every look. Off: a new chat each time.</small>
            </span>
          </label>
          <label className="field">
            <span>Folder the chat works in</span>
            <input value={w.folder} onChange={(e) => set({ folder: e.target.value })} placeholder="C:\Projects\ops" spellCheck={false} />
          </label>
          <div>
            <button className="btn small primary" disabled={busy} onClick={() => void onSave(w).then((ok) => ok && setOpen(false))}>
              Save
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

/** The task of the daily check; the user can change it before saving. */
const DAILY_TASK =
  'Check iMonitoring through iAgentHub: the active alarms and the devices that are down or in warning, in every tenant you can read. ' +
  'List them most serious first and say for each what it most likely means. ' +
  'Where the cause is not clear and the machine is among the servers you may ask for, ask for access to it (I approve it in iAgentHub or on Telegram) ' +
  'and look into it with read-only commands only: logs, services, disk, memory. Change nothing. End with what you suggest to do.';

function host(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

function statusText(n: number): string {
  if (n === 0) return 'not reached';
  if (n === 200) return 'OK';
  return String(n);
}

/** Settings → iMonitoring: tenants reached with their API key, the daily check, and what the agents read. */
export function IMonitoringPanel({ prefs }: { prefs: Prefs }) {
  const [st, setSt] = useState<IMonitoringState | null>(null);
  const [url, setUrl] = useState('');
  const [key, setKey] = useState('');
  const [agents, setAgents] = useState<AgentKind[]>(['claude', 'codex', 'gemini']);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [note, setNote] = useState('');
  const [naming, setNaming] = useState<{ id: string; name: string } | null>(null);
  const [daily, setDaily] = useState<Schedule | null>(null);
  const [codex] = useCodexState();

  useEffect(() => {
    void hub.imonitoring().then(setSt);
    return hub.onIMonitoring(setSt);
  }, []);

  const act = async (what: string, fn: () => Promise<IMonitoringState>) => {
    setBusy(what);
    setError('');
    setNote('');
    try {
      setSt(await fn());
      return true;
    } catch (e) {
      setError(errorText(e));
      return false;
    } finally {
      setBusy('');
    }
  };

  if (!st) return <p className="set-desc">Loading…</p>;
  const list = st.connections;
  return (
    <div className="setup imon">
      <p className="set-intro">
        Connect iMonitoring so Claude, Codex and Gemini can read your devices, sensors, alarms and their history, and look into the machine behind an alarm through Server access when you
        approve it. They only read: iAgentHub sends nothing but read requests, and the key stays sealed on this computer. Agents never see it.
      </p>

      {list.length > 0 && (
        <div className="prompt-list">
          {list.map((c) => (
            <div key={c.id} className="prompt-item">
              <div className="prompt-text">
                {naming?.id === c.id ? (
                  <form
                    className="imonitor-rename"
                    onSubmit={async (e) => {
                      e.preventDefault();
                      if (await act('rename', () => hub.imonitoringRename(c.id, naming.name))) setNaming(null);
                    }}
                  >
                    <input autoFocus value={naming.name} onChange={(e) => setNaming({ id: c.id, name: e.target.value })} aria-label="Name of the tenant" maxLength={60} />
                    <button className="btn small primary" disabled={!!busy}>
                      Save
                    </button>
                    <button type="button" className="btn small ghost" onClick={() => setNaming(null)}>
                      Cancel
                    </button>
                  </form>
                ) : (
                  <div className="set-title">
                    {c.name} {c.error ? <span className="badge warn">Needs a look</span> : <span className="badge ok">Connected</span>}
                  </div>
                )}
                <div className="set-desc">
                  {host(c.url)}
                  {c.tenant?.slug ? ` · tenant ${c.tenant.slug}` : ''} · key <code>{c.keyHint}</code>
                  {c.checkedAt ? ` · checked ${dateLabel(c.checkedAt)}` : ''}
                </div>
                {!c.error && c.security && (
                  <div className="set-desc">
                    {c.security === 'available'
                      ? 'Security findings (vulnerabilities): the agents can read them.'
                      : c.security === 'not-allowed'
                        ? 'Security findings: this key may not read them. Give it security:read in iMonitoring → Settings → API access, then press Check.'
                        : 'Security findings: this iMonitoring does not give them through its API yet.'}
                  </div>
                )}
                {c.error && <div className="git-error">{c.error}</div>}
                <label className="imonitor-changes">
                  <input type="checkbox" checked={!!c.changes} disabled={!!busy} onChange={(e) => void act('changes', () => hub.imonitoringSetChanges(c.id, e.target.checked))} />
                  <span>Let agents make changes</span>
                </label>
                <div className="set-desc">
                  Pause and resume sensors and devices, run a check now, acknowledge alarms, add devices and sensors. Each change shows you what it does, here or on Telegram, and goes to
                  iMonitoring only after you allow it. Never credentials. The key needs the rights for it in iMonitoring → Settings → API access.
                </div>
                <WatchBox c={c} folder={prefs.lastCwd ?? ''} busy={!!busy} onSave={(w) => act('watch', () => hub.imonitoringSetWatch(c.id, w))} />
              </div>
              <div className="prompt-actions">
                <ServerAgents value={c.agents} onChange={(a) => void act('agents', () => hub.imonitoringSetAgents(c.id, a))} disabled={!!busy} label="Who may read this tenant" />
                <button className="btn small ghost" disabled={!!busy} onClick={() => void act('test', () => hub.imonitoringTest(c.id))} title="Check that the key still works">
                  {busy === 'test' ? 'Checking…' : 'Check'}
                </button>
                <button className="btn small ghost" disabled={!!busy} onClick={() => setNaming({ id: c.id, name: c.name })}>
                  Rename
                </button>
                <ConfirmButton label="Remove" confirmLabel="Remove?" danger className="small" onConfirm={() => void act('remove', () => hub.imonitoringRemove(c.id))} />
              </div>
            </div>
          ))}
        </div>
      )}

      <form
        className="form imonitor-add"
        onSubmit={async (e) => {
          e.preventDefault();
          const had = list.length;
          if (await act('add', () => hub.imonitoringAdd({ url, key, agents }))) {
            setKey('');
            setNote(had === 0 ? 'Connected. New instances know it at once; instances already open learn it when you restart them.' : 'Saved.');
          }
        }}
      >
        <div className="set-title">{list.length ? 'Connect another tenant, or give one a new key' : 'Connect a tenant'}</div>
        <p className="set-desc">
          In iMonitoring, open Settings → API access and create a key; read access is enough. Each tenant has its own key, so a company with several tenants connects each one.
        </p>
        <label className="field">
          <span>Address of iMonitoring</span>
          <input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://monitoring.example.com" spellCheck={false} autoComplete="off" />
        </label>
        <label className="field">
          <span>API key</span>
          <input type="password" value={key} onChange={(e) => setKey(e.target.value)} placeholder="imn_v1_…" spellCheck={false} autoComplete="off" />
        </label>
        <div className="field agent-field">
          <span>Who may read it</span>
          <ServerAgents value={agents} onChange={setAgents} label="Who may read this tenant" />
        </div>
        {!st.secure && <div className="git-error">This computer has no system key store, so iAgentHub can not keep a key safely and will not save one.</div>}
        <div>
          <button className="btn small primary" disabled={!!busy || !url.trim() || !key.trim() || !st.secure}>
            {busy === 'add' ? 'Checking the key…' : 'Connect'}
          </button>
        </div>
      </form>

      {error && <div className="git-error">{error}</div>}
      {note && <p className="set-desc imonitor-note">{note}</p>}

      {list.length > 0 && (
        <div className="imonitor-daily">
          <div className="set-title">Daily check</div>
          <p className="set-desc">
            A scheduled task that looks at the alarms every morning and tells you what they mean. When the cause is not clear, it asks you for the server behind the alarm, here or on
            Telegram, and only reads there. The answer comes to Telegram too when it is linked.
          </p>
          {daily ? (
            <ScheduleEditor
              s={daily}
              codex={codex}
              computers={[]}
              onChange={setDaily}
              onCancel={() => setDaily(null)}
              onSave={async () => {
                setError('');
                try {
                  await hub.saveSchedule(daily);
                  setDaily(null);
                  setNote('Added. You find it under Scheduled tasks, where you can change or pause it.');
                } catch (e) {
                  setError(errorText(e));
                }
              }}
            />
          ) : (
            <button
              className="btn small"
              onClick={() => {
                const b = blank(prefs.defaultAgent ?? 'claude', prefs.lastCwd || prefs.projectsRoot || '');
                setNote('');
                setDaily({ ...b, name: 'iMonitoring daily check', task: DAILY_TASK, sameChat: true, when: { ...b.when, kind: 'daily', time: '08:00' } });
              }}
            >
              Add a daily check
            </button>
          )}
        </div>
      )}

      {st.log.length > 0 && (
        <div className="imonitor-log">
          <div className="set-title">What the agents read and changed</div>
          <table className="imonitor-table">
            <thead>
              <tr>
                <th>When</th>
                <th>Instance</th>
                <th>Tenant</th>
                <th>What</th>
                <th>Answer</th>
              </tr>
            </thead>
            <tbody>
              {st.log.slice(0, 30).map((l, i) => (
                <tr key={`${l.at}-${i}`} className={l.status === 200 ? '' : 'bad'}>
                  <td>{dateLabel(l.at)}</td>
                  <td>{l.instance}</td>
                  <td>{l.tenant}</td>
                  <td>
                    <code>{l.method ? `${l.method} ` : ''}{l.path}</code>
                  </td>
                  <td>{l.note ?? statusText(l.status)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
