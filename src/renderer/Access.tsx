import { useEffect, useMemo, useRef, useState } from 'react';
import type { AccessChoice, AccessEntry, AccessRequest, AccessState, AgentKind, Prefs } from '../shared/types';
import { visible } from '../shared/visible';
import { AgentScope } from './Agents';
import { errorText, hub } from './api';
import { Modal } from './Modals';
import { ConfirmButton } from './ui';
import { dateLabel } from './util';

const FOR: { key: string; label: string; agents: AgentKind[] }[] = [
  { key: 'claude', label: 'Claude', agents: ['claude'] },
  { key: 'codex', label: 'Codex', agents: ['codex'] },
  { key: 'both', label: 'Both', agents: ['claude', 'codex'] },
];

/** Which agents may ask for one server (also used for iMonitoring tenants). */
export function ServerAgents({ value, onChange, disabled, label = 'Who may ask for this server' }: { value: AgentKind[]; onChange: (a: AgentKind[]) => void; disabled?: boolean; label?: string }) {
  const now = value.includes('claude') && value.includes('codex') ? 'both' : value.includes('codex') ? 'codex' : value.includes('claude') ? 'claude' : '';
  return (
    <div className="segmented small access-for" role="radiogroup" aria-label={label} title={now ? undefined : 'For nobody yet: choose who may use it'}>
      {FOR.map((f) => (
        <button
          key={f.key}
          type="button"
          role="radio"
          aria-checked={now === f.key}
          className={now === f.key ? 'on' : ''}
          disabled={disabled}
          onClick={(ev) => {
            ev.preventDefault();
            if (now !== f.key) onChange(f.agents);
          }}
        >
          {f.label}
        </button>
      ))}
    </div>
  );
}

function left(until: number): string {
  if (until === 0) return 'one command';
  const m = Math.max(0, Math.round((until - Date.now()) / 60_000));
  return m >= 60 ? `${Math.floor(m / 60)} h ${m % 60} min left` : `${m} min left`;
}

function kindLabel(e: AccessEntry): string {
  if (e.type === 'SSHShell') return `SSH ${e.host}${e.port ? ':' + e.port : ''}`;
  if (e.type === 'WebBrowser') return `Web ${e.host}${e.port ? ':' + e.port : ''}`;
  return `${e.type} ${e.host}`;
}

/** Keeps the access state in step with the main process. */
export function useAccess(): [AccessState | null, (s: AccessState) => void] {
  const [st, setSt] = useState<AccessState | null>(null);
  useEffect(() => hub.onAccess(setSt), []);
  return [st, setSt];
}

/** Settings → Server access. */
export function AccessPanel({ prefs, onPrefs }: { prefs: Prefs; onPrefs: (p: Partial<Prefs>) => void }) {
  const [st, setSt] = useAccess();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [filter, setFilter] = useState('');
  const [ready, setReady] = useState(false);
  const [log, setLog] = useState<string[]>([]);
  const [, tick] = useState(0);
  const logRef = useRef<HTMLPreElement>(null);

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

  const allowed = useMemo(() => new Set(st?.allowed ?? []), [st]);
  const groups = useMemo(() => {
    const q = filter.trim().toLowerCase();
    const m = new Map<string, AccessEntry[]>();
    for (const e of st?.entries ?? []) {
      if (q && !`${e.name} ${e.host} ${e.group}`.toLowerCase().includes(q)) continue;
      const g = e.group || 'No folder';
      if (!m.has(g)) m.set(g, []);
      m.get(g)!.push(e);
    }
    return [...m.entries()];
  }, [st, filter]);

  const setAllowed = (ids: string[]) => void act('allow', () => hub.accessSetAllowed(ids));
  const setAgents = (id: string, a: AgentKind[]) => void act('agents', () => hub.accessSetAgents(id, a));
  const codexServers = (st?.allowed ?? []).filter((id) => st?.agents?.[id]?.includes('codex')).length;
  const toggle = (id: string, on: boolean) => setAllowed(on ? [...allowed, id] : [...allowed].filter((x) => x !== id));
  const toggleGroup = (items: AccessEntry[], on: boolean) => {
    const ids = new Set(allowed);
    for (const e of items) on ? ids.add(e.id) : ids.delete(e.id);
    setAllowed([...ids]);
  };

  const parts: { key: 'pwsh' | 'module' | 'poshSsh' | 'rdm'; label: string; ok: boolean; info: string; why: string }[] = st && ready
    ? [
        ...(st.rdmApp === null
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
        { key: 'pwsh', label: 'PowerShell 7', ok: !!st.pwsh, info: st.pwsh ?? '', why: 'The Remote Desktop Manager module needs it.' },
        {
          key: 'module',
          label: 'Remote Desktop Manager module',
          ok: st.module,
          info: st.dataSource ? `Connected to the data source "${st.dataSource}"` : 'Devolutions.PowerShell',
          why: 'Reads your server list and hands the saved sign-in to the connection.',
        },
        { key: 'poshSsh', label: 'SSH module', ok: st.poshSsh, info: 'Posh-SSH', why: 'Runs commands on servers over SSH.' },
      ]
    : [];

  return (
    <div className="setup access">
      <p className="set-desc">
        Claude Code, and Codex if you allow it, can run commands on servers saved in Remote Desktop Manager without seeing their passwords. You choose which servers they may ask for. Each time an instance needs one, iAgentHub
        asks you, and you allow it for one command or for a limited time. iAgentHub takes the sign-in from Remote Desktop Manager and passes it to the connection; the agent only gets the output.
      </p>

      <h3 className="setup-h">A server you tick is for</h3>
      <AgentScope
        value={prefs.accessAgents ?? ['claude']}
        onChange={(v) => onPrefs({ accessAgents: v })}
        codexNote="Codex has no hooks in iAgentHub, so iAgentHub can not stop it from reading Remote Desktop Manager's or iAgentHub's own files by itself. It is told not to, and every server still needs your OK. Allow Codex only servers you trust it with."
      />
      <p className="set-desc">
        Each ticked server below has its own choice: Claude, Codex or both. This is only what a server you tick starts with. An agent with no server gets no access at all; instances started before a change pick it up when they start again.
      </p>

      <h3 className="setup-h">What this needs</h3>
      {!ready && <p className="set-desc">Reading Remote Desktop Manager…</p>}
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
            <button className="btn small primary" disabled={!!busy || (p.key !== 'pwsh' && p.key !== 'rdm' && !st?.pwsh)} onClick={() => void act(p.key, () => hub.accessInstall(p.key))}>
              {busy === p.key ? 'Installing…' : 'Install'}
            </button>
          )}
        </div>
      ))}
      {st?.error && st.pwsh && <div className="git-error">{st.error}</div>}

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
        <h3 className="setup-h">Servers the agents may ask for</h3>
        <button className="btn small ghost" disabled={!!busy || !st?.module} onClick={() => void act('reload', () => hub.access(true))}>
          {busy === 'reload' ? 'Reading…' : 'Read the list again'}
        </button>
      </div>
      <p className="set-desc">
        Servers that are not ticked are refused without asking you. Ticking one does not allow anything yet; iAgentHub still asks every time. Next to each ticked server, choose who may ask for it.
      </p>
      {codexServers > 0 && !(prefs.accessAgents ?? ['claude']).includes('codex') && (
        <p className="agent-scope-note">
          Codex may ask for {codexServers} {codexServers === 1 ? 'server' : 'servers'}. Codex has no hooks in iAgentHub, so it is only told not to read Remote Desktop Manager's or iAgentHub's own files; every server still needs your OK.
        </p>
      )}
      {st?.module && st.entries && st.entries.length > 8 && (
        <input className="search access-filter" placeholder="Find a server" value={filter} onChange={(e) => setFilter(e.target.value)} spellCheck={false} />
      )}
      {st?.module && st.entries?.length === 0 && <p className="set-desc">Remote Desktop Manager has no servers in this data source.</p>}
      {groups.map(([g, items]) => {
        const on = items.filter((e) => allowed.has(e.id)).length;
        return (
          <div key={g} className="access-group">
            <label className="access-group-head">
              <input type="checkbox" checked={on === items.length} ref={(el) => {
                  if (el) el.indeterminate = on > 0 && on < items.length;
                }} onChange={(e) => toggleGroup(items, e.target.checked)} />
              <span>{g}</span>
              <span className="access-count">
                {on} of {items.length}
              </span>
            </label>
            {items.map((e) => (
              <label key={e.id} className={`access-entry ${allowed.has(e.id) ? 'on' : ''}`}>
                <input type="checkbox" checked={allowed.has(e.id)} onChange={(ev) => toggle(e.id, ev.target.checked)} />
                <span className="access-name">{e.name}</span>
                <span className="access-host">{kindLabel(e)}</span>
                {allowed.has(e.id) ? <ServerAgents value={st?.agents?.[e.id] ?? ['claude']} onChange={(a) => setAgents(e.id, a)} disabled={!!busy} /> : <span />}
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
              </label>
            ))}
          </div>
        );
      })}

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
      {log.length > 0 && (
        <pre className="setup-log" ref={logRef}>
          {log.join('\n')}
        </pre>
      )}
    </div>
  );
}

const CHOICES: { id: AccessChoice; label: string }[] = [
  { id: 'once', label: 'This command only' },
  { id: '30m', label: '30 min' },
  { id: '2h', label: '2 hours' },
  { id: '8h', label: '8 hours' },
];

/** Shown over everything when an instance asks to use a server. Later hides it; the request keeps waiting behind a button in the header. */
export function AccessPrompt({ req, more, onDone, onLater }: { req: AccessRequest; more: number; onDone: (s: AccessState) => void; onLater?: () => void }) {
  const [busy, setBusy] = useState(false);
  const lines = req.detail.split('\n').length;
  const decide = async (c: AccessChoice) => {
    setBusy(true);
    try {
      onDone(await hub.accessDecide(req.id, c));
    } finally {
      setBusy(false);
    }
  };
  const who = req.agent === 'codex' ? 'Codex' : 'Claude';
  return (
    <Modal title={`${who} asks to use a server`} onClose={() => (onLater ? onLater() : void decide('deny'))} className="access-prompt">
      <div className="ap-body">
        <p className="ap-who">
          <b>{req.instance}</b> ({who}) wants to {req.kind === 'ssh' ? 'run a command over SSH on' : 'call the web API of'}
        </p>
        <div className="ap-server">
          <span className="ap-name">{req.entryName}</span>
          <span className="ap-host">{req.host}</span>
        </div>
        <div className="ap-label">{req.kind === 'ssh' ? 'First command' : 'First request'}</div>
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
        {CHOICES.map((c) => (
          <button key={c.id} className={`btn ${c.id === 'once' ? 'primary' : ''}`} disabled={busy} onClick={() => void decide(c.id)}>
            {c.label}
          </button>
        ))}
      </div>
    </Modal>
  );
}
