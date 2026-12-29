import { useEffect, useState } from 'react';
import type { BuildFolder, DevicePeer, DevicesState, Prefs, SyncOptions } from '../shared/types';
import { errorText, hub } from './api';
import { ConfirmButton, Toggle } from './ui';
import { dateLabel } from './util';
import './devices.css';

const INTERVALS: [number, string][] = [
  [0, 'Only with Sync now'],
  [1, 'Every minute'],
  [5, 'Every 5 minutes'],
  [15, 'Every 15 minutes'],
  [60, 'Every hour'],
];

const GROUPS: { key: keyof Omit<SyncOptions, 'interval'>; title: string; desc: string }[] = [
  { key: 'conversations', title: 'Conversations', desc: 'Claude Code and Codex conversations, and Claude’s memory for each project. Each goes into the same project on the other computer.' },
  { key: 'instances', title: 'Instance list', desc: 'The instances with their names, so you can continue them there.' },
  { key: 'settings', title: 'iAgentHub settings', desc: 'Alerts, font size, the default agent, saved prompts, workflows, scheduled tasks and the mail signature.' },
  { key: 'instructions', title: 'Instructions for every project', desc: 'CLAUDE.md and AGENTS.md, and the commands, agents, skills and prompts of Claude Code and Codex.' },
  {
    key: 'git',
    title: 'Git projects on the same version',
    desc: 'For projects with Git on both computers, what was pushed from the other computer is pulled here each time they sync, only when nothing here is uncommitted and nothing has to be merged; otherwise you see why. Continuing a chat or Take over never pulls: you are told when the project here is behind, or when the other computer has commits not pushed or changes not committed.',
  },
];

const platformLabel = (p: string) => (p === 'mac' ? 'Mac' : p === 'windows' ? 'Windows' : p === 'linux' ? 'Linux' : '');

function bytesLabel(n: number) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`;
  return `${(n / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

function countdown(until: number) {
  const s = Math.max(0, Math.round((until - Date.now()) / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/** Settings → Devices: iAgentHub on the user's other computers. */
export function DevicesPanel({ prefs, onPrefs }: { prefs?: Prefs; onPrefs?: (p: Partial<Prefs>) => void } = {}) {
  const [st, setSt] = useState<DevicesState | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [name, setName] = useState('');
  const [joining, setJoining] = useState(false);
  const [code, setCode] = useState('');
  const [address, setAddress] = useState('');
  const [, tick] = useState(0);

  useEffect(() => {
    void hub.devices().then((s) => {
      setSt(s);
      setName(s.me.name);
    });
    const off = hub.onDevices(setSt);
    const t = setInterval(() => tick((x) => x + 1), 1000);
    return () => {
      off();
      clearInterval(t);
    };
  }, []);

  const act = async (label: string, fn: () => Promise<DevicesState | void>) => {
    setBusy(label);
    setError('');
    try {
      const r = await fn();
      if (r) setSt(r);
      return true;
    } catch (e) {
      setError(errorText(e));
      return false;
    } finally {
      setBusy(null);
    }
  };

  if (!st) return <p className="set-desc">Loading…</p>;
  const online = st.peers.filter((p) => p.online).length;

  return (
    <div className="setup devices">
      <p className="set-intro">
        Keep iAgentHub on your other computers up to date: conversations of Claude Code and Codex, the instance list, settings and instructions. The computers talk only to each other,
        encrypted, when they are in the same network or connected by VPN. There is no account and no server in between.
      </p>

      <h3 className="setup-h">This computer</h3>
      <div className="dev-me">
        <label className="field">
          <span>Name the other computers see</span>
          <div className="folder-row">
            <input value={name} onChange={(e) => setName(e.target.value)} maxLength={60} spellCheck={false} />
            <button className="btn" disabled={!!busy || !name.trim() || name.trim() === st.me.name} onClick={() => void act('rename', () => hub.devicesRename(name))}>
              Save
            </button>
          </div>
        </label>
        <div className="set-desc">
          {st.me.addresses.length ? `Address in this network: ${st.me.addresses.join(', ')}` : 'No network connection.'}
          {st.me.listening ? ' · Reachable for paired computers' : ''}
        </div>
        {st.me.error && <div className="git-error">{st.me.error}</div>}
      </div>

      <h3 className="setup-h">Paired computers</h3>
      {!st.peers.length && <p className="set-desc">None yet. Pair one below.</p>}
      {st.peers.map((p) => (
        <PeerRow key={p.id} p={p} busy={busy} act={act} prefs={prefs} onPrefs={onPrefs} />
      ))}

      <h3 className="setup-h">Add a computer</h3>
      {st.pairing ? (
        <div className="dev-pair">
          <div className="set-desc">On the other computer, open Settings → Devices → Enter a code, and type:</div>
          <div className="dev-code">{st.pairing.code}</div>
          <div className="set-desc">
            Valid for {countdown(st.pairing.expires)}, once. If the other computer does not find this one by itself (over a VPN), type this address there too:{' '}
            <b>{st.me.addresses.join(', ') || 'no address'}</b>
          </div>
          <button className="btn small ghost" onClick={() => void act('stop', () => hub.devicesStopPair())}>
            Cancel
          </button>
        </div>
      ) : joining ? (
        <form
          className="dev-pair form"
          onSubmit={(e) => {
            e.preventDefault();
            void act('join', () => hub.devicesJoin(code, address)).then((ok) => {
              if (ok) {
                setJoining(false);
                setCode('');
                setAddress('');
              }
            });
          }}
        >
          <label className="field">
            <span>Code shown on the other computer</span>
            <input autoFocus value={code} onChange={(e) => setCode(e.target.value.toUpperCase())} placeholder="ABCD-EFGH-JKLM" spellCheck={false} className="dev-code-input" />
          </label>
          <label className="field">
            <span>Its address (only if it is not found by itself, e.g. over a VPN)</span>
            <input value={address} onChange={(e) => setAddress(e.target.value)} placeholder="e.g. 10.8.0.5" spellCheck={false} />
          </label>
          {st.found.length > 0 && (
            <div className="chips">
              {st.found.map((f) => (
                <button type="button" key={f.id} className={`chip ${address === f.address ? 'on' : ''}`} onClick={() => setAddress(f.address)} title={f.pairing ? 'Shows a code now' : 'iAgentHub on this computer'}>
                  {f.name} ({f.address}){f.pairing ? ' · shows a code' : ''}
                </button>
              ))}
            </div>
          )}
          <div className="form-actions">
            <button type="button" className="btn ghost" onClick={() => setJoining(false)}>
              Cancel
            </button>
            <button type="submit" className="btn primary" disabled={!!busy || code.replace(/[^0-9A-Za-z]/g, '').length !== 12}>
              {busy === 'join' ? 'Pairing…' : 'Pair'}
            </button>
          </div>
        </form>
      ) : (
        <div className="dev-actions">
          <button className="btn small primary" disabled={!!busy} onClick={() => void act('pair', () => hub.devicesPair())}>
            Show a code on this computer
          </button>
          <button
            className="btn small"
            disabled={!!busy}
            onClick={() => {
              setJoining(true);
              void hub.devicesScan().then(setSt);
            }}
          >
            Enter a code from the other computer
          </button>
        </div>
      )}
      <p className="set-desc">The first time, Windows or macOS asks whether iAgentHub may accept connections. Allow it for private networks.</p>

      <h3 className="setup-h">Sync</h3>
      <div className="dev-sync">
        <select className="mini-input" value={st.options.interval} onChange={(e) => void act('opt', () => hub.devicesOptions({ interval: Number(e.target.value) }))}>
          {INTERVALS.map(([v, l]) => (
            <option key={v} value={v}>
              {l}
            </option>
          ))}
        </select>
        <button className="btn small primary" disabled={!!busy || !online} onClick={() => void act('sync', () => hub.devicesSyncNow())} title={online ? '' : 'No paired computer is connected right now'}>
          {busy === 'sync' ? 'Syncing…' : 'Sync now'}
        </button>
        <span className="set-desc">An instance you close goes to the other computers right away.</span>
      </div>
      {GROUPS.map((g) => (
        <div key={g.key} className="set-row">
          <div className="set-text">
            <div className="set-title">{g.title}</div>
            <div className="set-desc">{g.desc}</div>
          </div>
          <div className="set-ctl">
            <Toggle checked={st.options[g.key] !== false} label={g.title} onChange={(v) => void act('opt', () => hub.devicesOptions({ [g.key]: v }))} />
          </div>
        </div>
      ))}

      {st.pending.length > 0 && (
        <>
          <h3 className="setup-h">Projects not found on this computer</h3>
          <p className="set-desc">
            Their conversations wait until the project has a folder here. Use the folder it already has (also under another name), create a new one, or get the project from
            Git. To work on the project here it also needs its files: from Git, or with Create with files, which brings them over and keeps them the same on both computers.
          </p>
          {st.pending.length > 1 && (
            <div className="dev-actions">
              <ConfirmButton
                label={`Create all ${st.pending.length} here`}
                confirmLabel={st.pending.some((f) => f.git) ? `Create ${st.pending.length} here? Projects with Git come from Git` : `Create ${st.pending.length} folders?`}
                className="small"
                onConfirm={() => void act('createAll', () => hub.devicesCreateAll())}
                disabled={!!busy}
              />
              {st.pending.some((f) => f.filesOk && !f.git) && (
                <ConfirmButton
                  label={`Create all ${st.pending.length} with files`}
                  confirmLabel={`Create ${st.pending.length} folders and bring the files?`}
                  className="small"
                  onConfirm={() => void act('createAll', () => hub.devicesCreateAll(true))}
                  disabled={!!busy}
                />
              )}
            </div>
          )}
          {st.pending.map((f) => (
            <div key={f.peerId + f.cwd} className="tool-row missing dev-peer">
              <span className="tool-dot" />
              <div className="tool-text">
                <div className="set-title">{f.name}</div>
                <div className="set-desc">
                  <code className="path-line">{f.cwd}</code> on {f.peerName}
                </div>
                <div className="set-desc">
                  {[f.claude ? `${f.claude} Claude conversation${f.claude === 1 ? '' : 's'}` : '', f.codex ? `${f.codex} Codex conversation${f.codex === 1 ? '' : 's'}` : '', f.count - f.claude - f.codex > 0 ? `${f.count - f.claude - f.codex} other item${f.count - f.claude - f.codex === 1 ? '' : 's'}` : '']
                    .filter(Boolean)
                    .join(' · ')}
                </div>
                <div className="set-desc">
                  {f.git ? (
                    <>
                      Git: <code className="path-line">{f.git}</code>
                    </>
                  ) : f.filesOk ? (
                    'No Git on the other computer: Create with files brings its files over.'
                  ) : (
                    'Its files are not synced: this is not a project’s own folder.'
                  )}
                </div>
                {busy === 'clone:' + f.cwd && <div className="set-desc">Getting it from Git into {f.target}… this can take a while.</div>}
              </div>
              <div className="dev-peer-actions dev-pend-actions">
                <button
                  className="btn small"
                  disabled={!!busy}
                  title="The project is already here, maybe under another name"
                  onClick={async () => {
                    const local = await hub.pickFolder();
                    if (local) void act('map', () => hub.devicesMapFolder(f.peerId, f.cwd, local));
                  }}
                >
                  Use existing folder…
                </button>
                {f.git ? (
                  // A project with Git in an empty folder has none of its files or branches: its team workers can not continue there.
                  <ConfirmButton
                    label="Create here"
                    confirmLabel="Empty folder, without its Git? Get from Git is better"
                    className="small"
                    disabled={!!busy}
                    onConfirm={() => void act('create', () => hub.devicesCreateFolder(f.peerId, f.cwd))}
                  />
                ) : (
                  <button className="btn small" disabled={!!busy} title={`Creates ${f.target}: the conversations come in, the project's files do not`} onClick={() => void act('create', () => hub.devicesCreateFolder(f.peerId, f.cwd))}>
                    Create here
                  </button>
                )}
                {f.filesOk && (
                  <button
                    className={`btn small ${f.git ? '' : 'primary'}`}
                    disabled={!!busy}
                    title={`Creates ${f.target}, brings the project's files from ${f.peerName} and keeps them the same on both computers`}
                    onClick={() => void act('files:' + f.cwd, () => hub.devicesCreateFolder(f.peerId, f.cwd, true))}
                  >
                    {busy === 'files:' + f.cwd ? 'Starting…' : 'Create with files'}
                  </button>
                )}
                {f.git && (
                  <button className="btn small primary" disabled={!!busy} title={`git clone into ${f.target}, then the conversations come in`} onClick={() => void act('clone:' + f.cwd, () => hub.devicesCloneFolder(f.peerId, f.cwd))}>
                    {busy === 'clone:' + f.cwd ? 'Getting it…' : 'Get from Git'}
                  </button>
                )}
              </div>
            </div>
          ))}
        </>
      )}

      {st.mappings.length > 0 && (
        <>
          <h3 className="setup-h">Folders you chose</h3>
          {st.mappings.map((m) => (
            <div key={m.peerId + m.remote} className="tool-row ok">
              <span className="tool-dot" />
              <div className="tool-text">
                <div className="set-desc">
                  <code className="path-line">{m.remote}</code> on {m.peerName}
                </div>
                <div className="set-desc">
                  is <code className="path-line">{m.local}</code> here
                </div>
              </div>
              <div className="dev-peer-actions">
                {!st.files.some((x) => x.peerId === m.peerId && x.remote === m.remote) && (
                  <button
                    className="btn small"
                    disabled={!!busy}
                    title={`Brings the files from ${m.peerName} and keeps them the same on both computers`}
                    onClick={() => void act('files:' + m.remote, () => hub.devicesSyncFiles(m.peerId, m.remote, m.local))}
                  >
                    {busy === 'files:' + m.remote ? 'Starting…' : 'Sync files'}
                  </button>
                )}
                <button className="btn small ghost" disabled={!!busy} onClick={() => void act('map', () => hub.devicesMapFolder(m.peerId, m.remote, null))}>
                  Forget
                </button>
              </div>
            </div>
          ))}
        </>
      )}

      {st.options.git !== false && (st.git.length > 0 || st.gitBusy) && (
        <>
          <h3 className="setup-h">Git projects</h3>
          {st.gitBusy && <p className="set-desc">Getting what was pushed…</p>}
          {st.git.map((g) => (
            <div key={g.cwd} className={`tool-row ${g.ok ? 'ok' : 'missing'}`}>
              <span className="tool-dot" />
              <div className="tool-text">
                <div className="set-desc">
                  <code className="path-line">{g.cwd}</code>
                </div>
                <div className={g.ok ? 'set-desc' : 'git-error'}>
                  {g.result} · {dateLabel(g.at)}
                </div>
              </div>
            </div>
          ))}
        </>
      )}

      {st.files.length > 0 && (
        <>
          <h3 className="setup-h">Project files kept the same</h3>
          <p className="set-desc">
            The files of these folders are kept the same on both computers, in both directions, each time they sync and before a conversation continues here. Left out: .git,
            node_modules and similar build folders, and the folders dist and release until you choose them. A file that a sync replaces or removes goes to the sync trash first, so nothing is lost.
          </p>
          {st.files.map((f) => (
            <div key={f.peerId + f.local} className={`tool-row ${f.lastError ? 'missing' : 'ok'} dev-peer`}>
              <span className="tool-dot" />
              <div className="tool-text">
                <div className="set-desc">
                  <code className="path-line">{f.local}</code> here
                </div>
                <div className="set-desc">
                  and <code className="path-line">{f.remote}</code> on {f.peerName}
                </div>
                <div className="set-desc">
                  {f.progress ??
                    [f.count ? `${f.count.toLocaleString('en')} file${f.count === 1 ? '' : 's'} · ${bytesLabel(f.bytes)}` : '', f.lastResult ?? 'Not synced yet', f.lastSync ? dateLabel(f.lastSync) : '']
                      .filter(Boolean)
                      .join(' · ')}
                </div>
                {f.lastError && !f.progress && <div className="git-error">{f.lastError}</div>}
                <BuildFolders f={f} />
              </div>
              <ConfirmButton
                label="Stop"
                confirmLabel="Stop syncing these files?"
                className="small ghost"
                disabled={!!busy}
                onConfirm={() => void act('files-off', () => hub.devicesSyncFiles(f.peerId, f.remote, null))}
              />
            </div>
          ))}
        </>
      )}

      <h3 className="setup-h">Set up on each computer</h3>
      <ul className="dev-list set-desc">
        <li>Signing in to Claude Code and to Codex (ChatGPT), and GitHub. Passwords and sign-ins never leave a computer.</li>
        <li>Google: connect it in Settings → Google on each computer.</li>
        <li>Telegram and Discord: use a bot on one computer only, or both computers answer.</li>
        <li>Server access (Windows) and where data and projects are stored.</li>
      </ul>
      <p className="set-desc">
        A conversation open on one computer can not be continued on another at the same time: there it shows “Open on …”, and Take over closes it on the first computer and continues it
        here. Nothing is deleted by a sync: files it replaces or removes are kept in the app folder, under sync-trash.
      </p>
      {!st.secure && <div className="git-error">This system can not encrypt the pairing keys, so they are stored in plain form in the app folder.</div>}
      {error && <div className="git-error">{error}</div>}
    </div>
  );
}

/** The dist and release folders of a synced project: left out, unless the user keeps finished packages there. */
function BuildFolders({ f }: { f: DevicesState['files'][number] }) {
  const [list, setList] = useState<BuildFolder[] | null>(null);
  const [on, setOn] = useState<string[]>([]);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const run = async (what: string, fn: () => Promise<void>) => {
    setBusy(what);
    setError('');
    try {
      await fn();
    } catch (e) {
      setError(errorText(e));
    }
    setBusy('');
  };
  const inside = (p: string) => on.some((a) => p.toLowerCase().startsWith(`${a.toLowerCase()}/`));
  const has = (p: string) => on.some((a) => a.toLowerCase() === p.toLowerCase()) || inside(p);
  const size = (x?: BuildFolder['here']) => (x ? `${x.more ? 'more than ' : ''}${x.files.toLocaleString('en')} file${x.files === 1 ? '' : 's'}, ${bytesLabel(x.bytes)}` : 'not there');
  return (
    <div className="set-desc build-folders">
      {f.also?.length ? `Also kept the same: ${f.also.join(', ')}. ` : 'The folders dist and release are left out. '}
      {!list && (
        <button
          className="link-btn"
          disabled={!!busy}
          onClick={() =>
            void run('look', async () => {
              setOn(f.also ?? []);
              setList(await hub.devicesBuildFolders(f.peerId, f.local));
            })
          }
        >
          {busy ? 'Looking on both computers…' : 'Choose…'}
        </button>
      )}
      {list && (
        <div>
          {!list.length && 'This project has no dist or release folder with files on either computer.'}
          {list.map((x) => (
            <label key={x.path} className="build-folder" style={{ paddingLeft: x.path.split('/').length > 1 ? 18 : 0 }}>
              <input
                type="checkbox"
                checked={has(x.path)}
                disabled={!!busy || inside(x.path)}
                onChange={(e) => setOn(e.target.checked ? [...on, x.path] : on.filter((a) => a.toLowerCase() !== x.path.toLowerCase()))}
              />
              <span>
                <code>{x.path}</code> · here {size(x.here)} · on {f.peerName} {size(x.there)}
              </span>
            </label>
          ))}
          <div className="build-actions">
            {list.length > 0 && (
              <button
                className="btn small"
                disabled={!!busy}
                onClick={() =>
                  void run('save', async () => {
                    await hub.devicesSetBuildFolders(f.peerId, f.local, on);
                    setList(null);
                  })
                }
              >
                {busy === 'save' ? 'Reading the files…' : 'Keep these the same'}
              </button>
            )}
            <button className="btn small ghost" disabled={!!busy} onClick={() => setList(null)}>
              Cancel
            </button>
          </div>
        </div>
      )}
      {error && <div className="git-error">{error}</div>}
    </div>
  );
}

function PeerRow({ p, busy, act, prefs, onPrefs }: { p: DevicePeer; busy: string | null; act: (label: string, fn: () => Promise<DevicesState | void>) => Promise<boolean>; prefs?: Prefs; onPrefs?: (p: Partial<Prefs>) => void }) {
  const [editing, setEditing] = useState(false);
  const [addrs, setAddrs] = useState(p.addresses.join(', '));
  const status = p.online ? `Connected${p.address ? ` (${p.address})` : ''}` : p.lastError || 'Not connected';
  return (
    <div className={`tool-row dev-peer ${p.online ? 'ok' : ''}`}>
      <span className="tool-dot" />
      <div className="tool-text">
        <div className="set-title">
          {p.name} {platformLabel(p.platform) && <span className="badge">{platformLabel(p.platform)}</span>}
          {p.syncing && <span className="badge ok">Syncing…</span>}
        </div>
        <div className="set-desc">
          {status}
          {p.online && p.openThere > 0 ? ` · ${p.openThere} conversation${p.openThere === 1 ? '' : 's'} open there` : ''}
        </div>
        <div className="folder-row">
          <Toggle
            checked={p.allowChats}
            label={`Let ${p.name} start chats on this computer`}
            onChange={(v) => void act('allowChats', () => hub.devicesAllowChats(p.id, v))}
          />
          <span>Let {p.name} start chats on this computer</span>
        </div>
        <div className="set-desc">It can read replies, send tasks, stop steps and close the chats it starts, and read and write in the chats of a team while it wraps that team up from there. App approvals stay here.</div>
        {p.allowChats && (
          <>
            <div className="folder-row">
              <Toggle
                checked={!!p.allowAnswers}
                label={`Let ${p.name} answer the agent's questions in those chats`}
                onChange={(v) => void act('allowAnswers', () => hub.devicesAllowAnswers(p.id, v))}
              />
              <span>…and answer the agent’s questions in those chats</span>
            </div>
            <div className="set-desc">This includes trusting folders and allowing agent commands. For a team that is wrapped up from there, also Push anyway when Cross-check stops its push. Other iAgentHub approvals stay here.</div>
          </>
        )}
        <div className="folder-row">
          <Toggle
            checked={!!p.allowServices}
            label={`Let ${p.name} use the server access and iMonitoring of this computer`}
            onChange={(v) => void act('allowServices', () => hub.devicesAllowServices(p.id, v))}
          />
          <span>Let {p.name} use the server access and iMonitoring of this computer</span>
        </div>
        <div className="set-desc">
          For a computer without Remote Desktop Manager or an iMonitoring key: its agents ask here, with the servers ticked here for each agent. The passwords in Remote Desktop Manager and the key never leave this computer. Each request is approved as always: on {p.name}, here or in Telegram.
        </div>
        <div className="folder-row">
          <Toggle
            checked={!!p.shareRo}
            label={`Share the read-only server accounts made here with ${p.name}`}
            onChange={(v) => void act('shareRo', () => hub.devicesShareAccounts(p.id, v))}
          />
          <span>Share the read-only server accounts made here with {p.name}</span>
        </div>
        <div className="set-desc">
          {p.name} then uses the same accounts, with the same keys, Windows passwords and Proxmox tokens, for the servers ticked there: nothing has to be made again. They go over the encrypted connection and are sealed by the system there. Turn it off, or remove an account here, and {p.name} forgets it.
          {p.givesRo ? ` ${p.name} shares its accounts with this computer.` : p.hasRo ? ` ${p.name} has ${p.hasRo === 1 ? 'an account' : `${p.hasRo} accounts`} it does not share with this computer; the same switch there gives them to it.` : ''}
        </div>
        <div className="folder-row">
          <Toggle
            checked={!!p.useServices}
            label={`Use the server access and iMonitoring of ${p.name}`}
            onChange={(v) => void act('useServices', () => hub.devicesUseServices(p.id, v))}
          />
          <span>Use the server access and iMonitoring of {p.name}</span>
        </div>
        <div className="set-desc">
          Servers that are ticked only on {p.name} run there, also when this computer has servers of its own; one that both have runs from here. iMonitoring that is not set up here is read there{p.online && !p.servesHere?.access && !p.servesHere?.imon ? `, once ${p.name} allows it (the switch above, on ${p.name})` : ''}.
        </div>
        {(['telegram', 'discord'] as const).map((via) => {
          const app = via === 'telegram' ? 'Telegram' : 'Discord';
          return (
            <div className="folder-row" key={via}>
              <Toggle
                checked={via === 'telegram' ? !!p.allowControl : !!p.allowDiscord}
                label={`Let the ${app} of ${p.name} see the chats here and type into them`}
                onChange={(v) => void act('allowControl', () => hub.devicesAllowControl(p.id, v, via))}
              />
              <span>Let the {app} of {p.name} see the chats here and type into them</span>
            </div>
          );
        })}
        <div className="set-desc">One bot for all your computers: the chats here show in its list, and their answers and questions come there.</div>
        {p.online && ((p.useServices && (p.servesHere?.access || p.servesHere?.imon)) || p.controlHere || p.discordHere) && (
          <div className="set-desc dev-main">
            {[
              p.useServices && p.servesHere?.access && `Agents here use the servers of ${p.name}`,
              p.useServices && p.servesHere?.imon && `read iMonitoring through ${p.name}`,
              (p.controlHere || p.discordHere) && `the chats of ${p.name} show in the ${[p.controlHere && 'Telegram', p.discordHere && 'Discord'].filter(Boolean).join(' and ')} here`,
            ].filter(Boolean).join('; ')}.
          </div>
        )}
        {p.allowChats && prefs && onPrefs && (!prefs.background || !prefs.openAtLogin) && (
          <div className="dev-ready">
            <div>
              <strong>So that {p.name} finds this computer ready</strong>
              <div className="set-desc">
                Chats from {p.name} start only while iAgentHub runs here.{' '}
                {!prefs.background && 'Keep running in the background lets you close the window without stopping it. '}
                {!prefs.openAtLogin && 'Start when you sign in starts it again after a restart, without a window. '}
                This computer must stay on and signed in (it can be locked).
              </div>
            </div>
            <button className="btn small primary" onClick={() => onPrefs({ background: true, openAtLogin: true })}>
              Turn {!prefs.background && !prefs.openAtLogin ? 'both' : 'it'} on
            </button>
          </div>
        )}
        {p.lastSync && (
          <div className="set-desc">
            Last sync {dateLabel(p.lastSync)}: {p.lastResult}
          </div>
        )}
        {editing && (
          <form
            className="folder-row dev-addr"
            onSubmit={(e) => {
              e.preventDefault();
              void act('addr', () =>
                hub.devicesAddresses(
                  p.id,
                  addrs.split(/[,\s]+/).filter(Boolean),
                ),
              ).then((ok) => ok && setEditing(false));
            }}
          >
            <input autoFocus value={addrs} onChange={(e) => setAddrs(e.target.value)} placeholder="Its address over the VPN, e.g. 10.8.0.5" spellCheck={false} />
            <button className="btn small primary" type="submit" disabled={!!busy}>
              Save
            </button>
          </form>
        )}
      </div>
      <div className="dev-peer-actions">
        {!editing && (
          <button className="btn small ghost" onClick={() => setEditing(true)} title="Where to reach it when it is not found in this network (VPN)">
            Address
          </button>
        )}
        <ConfirmButton label="Remove" confirmLabel="Unpair?" danger className="small" onConfirm={() => void act('remove', () => hub.devicesRemove(p.id))} />
      </div>
    </div>
  );
}

/**
 * Asked once for each paired computer, as soon as both are connected: may it use the read-only server accounts made here?
 * After a yes they go there at once, so no server gets a second one.
 */
export function ShareAccountsBar({ onError }: { onError: (m: string) => void }) {
  const [st, setSt] = useState<DevicesState | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    void hub.devices().then(setSt).catch(() => {});
    return hub.onDevices(setSt);
  }, []);
  const p = st?.peers.find((x) => x.askShareRo > 0);
  if (!p) return null;
  const answer = async (yes: boolean) => {
    setBusy(true);
    try {
      setSt(await hub.devicesShareAccounts(p.id, yes));
    } catch (e) {
      onError(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="restore-bar">
      <span title={`${p.name} gets the keys, Windows passwords and Proxmox tokens of these read-only accounts over the encrypted connection. Changes on servers still ask. You can take it back in Settings → Devices.`}>
        Let {p.name} use the {p.askShareRo === 1 ? 'read-only server account' : `${p.askShareRo} read-only server accounts`} made on this computer? Reading then runs there without asking, and no second user is made on the servers.
      </span>
      <button className="btn small primary" disabled={busy} onClick={() => void answer(true)}>
        Share with {p.name}
      </button>
      <button className="btn small ghost" disabled={busy} onClick={() => void answer(false)}>
        Don’t share
      </button>
    </div>
  );
}
