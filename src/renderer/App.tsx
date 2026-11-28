import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { HooksState, HubSession, Prefs } from '../shared/types';
import { errorText, hub, isMac } from './api';
import { GitModal } from './GitPanel';
import { AccessPrompt, useAccess } from './Access';
import { UsageMeter } from './Usage';
import { EditorPane, FilesPanel } from './Files';
import { SetupModal } from './Setup';
import { HistoryModal, NewSessionModal } from './Modals';
import { SettingsModal } from './Settings';
import { focusTerminalSoon, TerminalPane } from './TerminalPane';
import { ConfirmButton } from './ui';
import { displayName, firstLine, folderName, modelName, projectOf, statusLabel, statusLine, timeAgo } from './util';

const MOD = isMac ? '⌘' : 'Ctrl';
const COMMIT_REQUEST = 'Look at the uncommitted git changes in this project and commit them with a short, clear message.';

function Logo() {
  return (
    <svg className="logo" width="18" height="18" viewBox="0 0 18 18" aria-hidden="true">
      <rect x="1" y="2" width="16" height="3.2" rx="1.6" fill="#56c2e6" />
      <rect x="1" y="7.4" width="11" height="3.2" rx="1.6" fill="#f4b740" />
      <rect x="1" y="12.8" width="13.5" height="3.2" rx="1.6" fill="#74d39a" />
    </svg>
  );
}

function SessionRow({ s, selected, side, index, onClick }: { s: HubSession; selected: boolean; side?: boolean; index?: number; onClick: () => void }) {
  const branch = s.gitBranch && s.gitBranch !== 'HEAD' ? s.gitBranch : '';
  return (
    <button
      className={`row s-${s.status} ${selected ? 'selected' : ''} ${side ? 'side' : ''} ${s.managed && s.alive && s.status === 'ended' ? 'shell-only' : ''}`}
      onClick={onClick}
    >
      <span className="signal" aria-hidden="true" />
      <span className="row-body">
        <span className="row-top">
          <span className="row-title">{displayName(s)}</span>
          <span className="row-time">{timeAgo(s.statusSince)}</span>
        </span>
        <span className="row-folder">
          <span className="truncate">{folderName(s.worktreePath || s.cwd)}</span>
          {branch && <span className="branch">{branch}</span>}
          {index !== undefined && index < 9 && <kbd>{MOD}{index + 1}</kbd>}
        </span>
        <span className="row-status">{statusLine(s)}</span>
      </span>
    </button>
  );
}

function Group({ title, children, count }: { title: string; count: number; children: React.ReactNode }) {
  if (!count) return null;
  return (
    <section className="group">
      <h3>
        {title} <span className="group-count">{count}</span>
      </h3>
      {children}
    </section>
  );
}

function TitleEditor({ s }: { s: HubSession }) {
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState('');
  const start = () => {
    setValue(s.name ?? displayName(s));
    setEditing(true);
  };
  const save = () => {
    setEditing(false);
    const v = value.trim();
    if (v !== (s.name ?? displayName(s))) void hub.rename(s.id, v === (s.aiTitle ?? '') ? '' : v);
    focusTerminalSoon();
  };
  if (editing)
    return (
      <input
        className="title-input"
        autoFocus
        value={value}
        onChange={(e) => setValue(e.target.value)}
        onBlur={save}
        onKeyDown={(e) => {
          if (e.key === 'Enter') save();
          if (e.key === 'Escape') {
            e.stopPropagation();
            setEditing(false);
            focusTerminalSoon();
          }
        }}
        placeholder={s.aiTitle || 'Instance name'}
      />
    );
  return (
    <h1 className="title" onDoubleClick={start} title="Double-click to rename">
      <span className="truncate">{displayName(s)}</span>
      <button className="icon-btn subtle" onClick={start} aria-label="Rename">
        <svg width="13" height="13" viewBox="0 0 14 14"><path d="M9.5 2.5l2 2L5 11H3V9z" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" /></svg>
      </button>
    </h1>
  );
}

function ContextMeter({ s }: { s: HubSession }) {
  const u = s.usage;
  if (!u || !u.context) return null;
  const pct = Math.min(100, Math.round((u.context / u.contextMax) * 100));
  const level = pct >= 85 ? 'high' : pct >= 60 ? 'mid' : 'low';
  return (
    <span
      className={`ctx ${level}`}
      title={`Context in use: ${u.context.toLocaleString('en-GB')} of ${u.contextMax.toLocaleString('en-GB')} tokens.\nWritten by Claude in this conversation: ${u.totalOut.toLocaleString('en-GB')} tokens.${pct >= 85 ? '\nNearly full: Claude will compact the conversation soon, or type /compact.' : ''}`}
    >
      <span className="ctx-bar">
        <i style={{ width: `${pct}%` }} />
      </span>
      Context {pct}%
      {u.model && <span className="ctx-model">{modelName(u.model)}</span>}
    </span>
  );
}

function SplitMenu({ options, onPick, onClose }: { options: HubSession[]; onPick: (id: string) => void; onClose: () => void }) {
  useEffect(() => {
    const off = (e: MouseEvent) => {
      if (!(e.target as HTMLElement).closest('.split-menu')) onClose();
    };
    const key = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('mousedown', off, true);
    window.addEventListener('keydown', key, true);
    return () => {
      window.removeEventListener('mousedown', off, true);
      window.removeEventListener('keydown', key, true);
    };
  }, [onClose]);
  return (
    <div className="split-menu" role="menu">
      <div className="split-menu-title">Show next to it</div>
      {options.length === 0 && (
        <div className="split-menu-empty">Start a second instance first (New instance), then pick it here.</div>
      )}
      {options.map((o) => (
        <button key={o.id} role="menuitem" className={`split-opt s-${o.status}`} onClick={() => onPick(o.id)}>
          <i />
          <span className="truncate">{displayName(o)}</span>
        </button>
      ))}
    </div>
  );
}

function SessionHeader({
  s,
  splitOptions,
  splitOn,
  onSplit,
  onUnsplit,
  onGit,
  onFiles,
  filesOn,
  onResume,
  onError,
  access,
  onAccess,
}: {
  access?: { count: number; until: number };
  onAccess: () => void;
  s: HubSession;
  splitOptions: HubSession[];
  splitOn: boolean;
  onSplit: (id: string) => void;
  onUnsplit: () => void;
  onGit: () => void;
  onFiles: () => void;
  filesOn: boolean;
  onResume: () => void;
  onError: (m: string) => void;
}) {
  const [menu, setMenu] = useState(false);
  const branch = s.gitBranch && s.gitBranch !== 'HEAD' ? s.gitBranch : '';
  const latest = s.lastAssistant || s.summary;
  const wrap = (p: Promise<unknown>) => p.catch((e) => onError(errorText(e)));
  const folder = s.worktreePath || s.cwd;
  return (
    <div className={`head s-${s.status}`}>
      <div className="head-top">
        <div className="head-id">
          <TitleEditor s={s} />
          <div className="head-meta">
            <span className="path" title={folder}>
              {folder}
            </span>
            {branch && <span className="branch">{branch}</span>}
            {s.worktree && (
              <span className="branch wt" title="This instance works in its own git worktree">
                working copy
              </span>
            )}
            <ContextMeter s={s} />
          </div>
        </div>
        <div className="head-actions">
          <span className="pill">
            <i />
            {statusLabel(s)}
            <span className="pill-time">{timeAgo(s.statusSince)}</span>
          </span>
          {access && access.count > 0 && (
            <button className="btn small ghost access-chip" onClick={onAccess} title="This instance may use servers right now. Click to see or end it.">
              {access.count === 1 ? 'Server access' : `${access.count} servers`}
              <span className="pill-time">{access.until === 0 ? '1 command' : `${Math.max(1, Math.round((access.until - Date.now()) / 60_000))} min`}</span>
            </button>
          )}
          {folder && (
            <>
              <button className={`btn small ghost ${filesOn ? 'on' : ''}`} onClick={onFiles} title={`Files Claude changed, Git changes and the editor (${MOD}+Shift+E)`}>
                Files{s.changedFiles?.length ? ` ${s.changedFiles.length}` : ''}
              </button>
              <button className="btn small ghost" onClick={onGit} title={`${MOD}+Shift+G`}>
                Git
              </button>
              <button className="btn small ghost" onClick={() => void wrap(hub.openFolder(folder))}>
                Open folder
              </button>
            </>
          )}
          {s.managed && s.ranThisRun && (splitOn || splitOptions.length > 0) && (
            <span className="split-wrap">
              <button
                className={`btn small ghost ${splitOn ? 'on' : ''}`}
                onClick={() => (splitOn ? onUnsplit() : setMenu((m) => !m))}
                title={splitOn ? 'Back to one terminal' : `Two terminals side by side (${MOD}+Shift+D)`}
              >
                {splitOn ? 'One terminal' : 'Side by side'}
              </button>
              {menu && !splitOn && (
                <SplitMenu
                  options={splitOptions}
                  onClose={() => setMenu(false)}
                  onPick={(id) => {
                    setMenu(false);
                    onSplit(id);
                  }}
                />
              )}
            </span>
          )}
          {s.managed && s.alive && (
            <ConfirmButton label="Close" confirmLabel={s.status === 'working' ? 'It’s working! Close anyway?' : 'Close it?'} danger onConfirm={() => void wrap(hub.kill(s.id))} />
          )}
          {s.managed && !s.alive && (
            <>
              <ConfirmButton
                label="Remove from list"
                confirmLabel="Remove? The conversation stays saved"
                title="Hides it from this list. Nothing is deleted: the conversation stays saved and can be continued from Past conversations."
                danger
                onConfirm={() => void wrap(hub.remove(s.id))}
              />
              <button className="btn small primary" onClick={onResume}>
                Continue
              </button>
            </>
          )}
          {!s.managed && s.status === 'ended' && (
            <button className="btn small primary" onClick={onResume}>
              Continue here
            </button>
          )}
        </div>
      </div>
      <dl className="brief">
        <div className="brief-now">
          <dt>Now</dt>
          <dd title={statusLine(s)}>{statusLine(s)}</dd>
        </div>
        {s.lastPrompt && (
          <div>
            <dt>Task</dt>
            <dd title={s.lastPrompt}>{firstLine(s.lastPrompt, 400)}</dd>
          </div>
        )}
        {latest && (
          <div>
            <dt>Latest</dt>
            <dd title={latest}>{firstLine(latest, 400)}</dd>
          </div>
        )}
      </dl>
    </div>
  );
}

function SideHeader({ s, onSwap, onClose }: { s: HubSession; onSwap: () => void; onClose: () => void }) {
  return (
    <div className={`side-head s-${s.status}`}>
      <span className="signal-dot" />
      <span className="side-title truncate" title={displayName(s)}>
        {displayName(s)}
      </span>
      <span className="side-status truncate">{statusLine(s)}</span>
      <button className="icon-btn subtle" onClick={onSwap} title="Make this the main one" aria-label="Swap">
        <svg width="14" height="14" viewBox="0 0 14 14"><path d="M2 5h9l-2.5-2.5M12 9H3l2.5 2.5" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" /></svg>
      </button>
      <button className="icon-btn subtle" onClick={onClose} title="Close this side" aria-label="Close side">
        <svg width="12" height="12" viewBox="0 0 14 14"><path d="M3 3l8 8M11 3l-8 8" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" /></svg>
      </button>
    </div>
  );
}

function StatusFooter({ hooks, onSettings }: { hooks: HooksState | null; onSettings: () => void }) {
  if (!hooks) return null;
  let text: string;
  let ok = false;
  if (hooks.serverError) text = hooks.serverError;
  else if (hooks.error) text = hooks.error;
  else if (hooks.installed) {
    ok = true;
    text = 'Live status is on';
  } else text = 'Live status is off';
  return (
    <footer className={`hooks ${ok ? 'ok' : 'off'}`}>
      <span className="hooks-dot" />
      <span className="hooks-text truncate" title={text}>
        {text}
      </span>
      <button className="link" onClick={onSettings}>
        Settings
      </button>
    </footer>
  );
}

function EmptyState({ onNew, onHistory }: { onNew: () => void; onHistory: () => void }) {
  return (
    <div className="empty">
      <Logo />
      <h2>No instances yet</h2>
      <p>Start Claude Code in any project. Each instance gets its own terminal, and the list on the left shows what it is working on and when it needs you.</p>
      <div className="empty-actions">
        <button className="btn primary" onClick={onNew}>
          New instance
        </button>
        <button className="btn" onClick={onHistory}>
          Continue a past conversation
        </button>
      </div>
      <p className="hint">
        {MOD}+Shift+N new instance · {MOD}+Shift+H past conversations · {MOD}+1 to 9 switch instances
      </p>
    </div>
  );
}

function InfoPanel({ s, onResume }: { s: HubSession; onResume: () => void }) {
  const external = !s.managed;
  return (
    <div className="info-panel">
      <div className="info-card">
        <h2>{external ? 'This session was started outside iAgentHub' : 'This instance is closed'}</h2>
        <p className="muted">
          {external
            ? 'Its terminal is in the window where you started it, so it can’t be shown here. Status and topic are followed as usual.'
            : 'The conversation is saved. When you continue it, Claude picks up exactly where you left off.'}
        </p>
        {s.lastAssistant && (
          <>
            <h3>Last answer</h3>
            <div className="last-message">{s.lastAssistant}</div>
          </>
        )}
        {(!external || s.status === 'ended') && (
          <button className="btn primary" onClick={onResume}>
            {external ? 'Continue here' : 'Continue'}
          </button>
        )}
      </div>
    </div>
  );
}

type ModalKind = 'new' | 'history' | 'settings' | 'git' | 'setup' | null;

export function App() {
  const [sessions, setSessions] = useState<HubSession[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [splitId, setSplitId] = useState<string | null>(null);
  const [modal, setModal] = useState<ModalKind>(null);
  const [newCwd, setNewCwd] = useState<string | undefined>();
  const [hooks, setHooks] = useState<HooksState | null>(null);
  const [prefs, setPrefs] = useState<Prefs | null>(null);
  const [version, setVersion] = useState('');
  const [restore, setRestore] = useState<string[]>([]);
  const [toast, setToast] = useState('');
  const [filesOn, setFilesOn] = useState(false);
  const [openFiles, setOpenFiles] = useState<Record<string, string>>({});
  const [settingsSection, setSettingsSection] = useState<string | undefined>();
  const [accessState, setAccessState] = useAccess();
  const [, setTick] = useState(0);
  const sizeRef = useRef({ cols: 120, rows: 34 });
  const restoreChecked = useRef(false);

  useEffect(() => {
    void hub.list().then(setSessions);
    void hub.hooks().then(setHooks);
    void hub.prefs().then(setPrefs);
    void hub.info().then((i) => setVersion(i.version));
    const offs = [
      hub.onSessions(setSessions),
      hub.onPrefs(setPrefs),
      hub.onSelect((id) => {
        setModal(null);
        setSelectedId(id);
      }),
      hub.onOpenFile(({ id, path }) => {
        setModal(null);
        setSelectedId(id);
        setFilesOn(true);
        setOpenFiles((o) => ({ ...o, [id]: path }));
      }),
      hub.onMenu((cmd) => {
        if (cmd === 'access' || cmd === 'google') {
          setSettingsSection(cmd);
          setModal('settings');
          return;
        }
        setModal(cmd === 'history' ? 'history' : cmd === 'settings' ? 'settings' : cmd === 'git' ? 'git' : cmd === 'setup' ? 'setup' : 'new');
      }),
    ];
    const t = setInterval(() => setTick((x) => x + 1), 20_000);
    return () => {
      offs.forEach((o) => o());
      clearInterval(t);
    };
  }, []);

  // First start: offer to install what is missing and to connect GitHub.
  const setupChecked = useRef(false);
  useEffect(() => {
    if (!prefs || setupChecked.current || prefs.setupSeen) return;
    setupChecked.current = true;
    void Promise.all([hub.tools(), hub.github()]).then(([t, g]) => {
      if (t.some((x) => !x.installed) || !g.loggedIn) setModal((m) => m ?? 'setup');
      else void hub.setPrefs({ setupSeen: true });
    });
  }, [prefs]);

  useEffect(() => {
    if (!prefs || restoreChecked.current) return;
    restoreChecked.current = true;
    if (prefs.restoreMode === 'ask') void hub.restoreList().then(setRestore);
  }, [prefs]);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(''), 7000);
    return () => clearTimeout(t);
  }, [toast]);

  const root = prefs?.projectsRoot;

  // Active instances, grouped by project in the order the projects were first opened.
  const activeGroups = useMemo(() => {
    const act = sessions.filter((s) => s.managed && s.alive).sort((a, b) => a.createdAt - b.createdAt);
    const groups = new Map<string, { name: string; items: HubSession[] }>();
    for (const s of act) {
      const p = projectOf(s.cwd, root);
      if (!groups.has(p.key)) groups.set(p.key, { name: p.name, items: [] });
      groups.get(p.key)!.items.push(s);
    }
    return [...groups.values()];
  }, [sessions, root]);
  const active = useMemo(() => activeGroups.flatMap((g) => g.items), [activeGroups]);
  const closed = useMemo(() => sessions.filter((s) => s.managed && !s.alive).sort((a, b) => b.updatedAt - a.updatedAt), [sessions]);
  const external = useMemo(() => sessions.filter((s) => !s.managed).sort((a, b) => b.updatedAt - a.updatedAt), [sessions]);
  const ordered = useMemo(() => [...active, ...external, ...closed], [active, closed, external]);
  const selected = sessions.find((s) => s.id === selectedId) ?? null;
  const attention = ordered.filter((s) => s.status === 'waiting' || s.status === 'error');
  const workingCount = sessions.filter((s) => s.status === 'working').length;
  const terminals = sessions.filter((s) => s.managed && s.ranThisRun);
  const isTerm = (s: HubSession | null | undefined) => !!s && s.managed && s.ranThisRun;
  const side = splitId && splitId !== selectedId && isTerm(selected) ? (terminals.find((t) => t.id === splitId) ?? null) : null;
  const splitOptions = terminals.filter((t) => t.id !== selectedId && t.alive);

  useEffect(() => {
    if (!selected && ordered.length) setSelectedId(ordered[0].id);
  }, [selected, ordered]);

  useEffect(() => hub.setSelected(selectedId), [selectedId]);

  const select = useCallback(
    (id: string) => {
      // Picking the side terminal from the list swaps the two.
      if (id === splitId && selectedId) setSplitId(selectedId);
      setSelectedId(id);
      focusTerminalSoon();
    },
    [splitId, selectedId],
  );

  const jumpToAttention = () => {
    if (!attention.length) return;
    const i = attention.findIndex((s) => s.id === selectedId);
    select(attention[(i + 1) % attention.length].id);
  };

  const resumeSelected = async (s: HubSession) => {
    try {
      if (s.managed) await hub.restart(s.id, sizeRef.current.cols, sizeRef.current.rows);
      else {
        const id = await hub.resume({ claudeSessionId: s.claudeSessionId, cwd: s.cwd, ...sizeRef.current });
        await hub.remove(s.id);
        select(id);
      }
      focusTerminalSoon();
    } catch (e) {
      setToast(errorText(e));
    }
  };

  const updatePrefs = (patch: Partial<Prefs>) => {
    void hub
      .setPrefs(patch)
      .then(setPrefs)
      .catch((e) => setToast(errorText(e)));
  };

  const openNew = (cwd?: string) => {
    setNewCwd(cwd);
    setModal('new');
  };

  // App shortcuts run in the capture phase, before the terminal sees the keys.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const mod = isMac ? e.metaKey : e.ctrlKey;
      if (!mod || e.altKey) return;
      const k = e.key.toLowerCase();
      let handled = true;
      if (e.shiftKey && k === 'n') openNew();
      else if (e.shiftKey && k === 'h') setModal('history');
      else if (e.shiftKey && k === 'g' && selected) setModal('git');
      else if (e.shiftKey && k === 'e' && selected) setFilesOn((f) => !f);
      else if (e.shiftKey && k === 'd' && isTerm(selected)) {
        if (side) setSplitId(null);
        else if (splitOptions[0]) setSplitId(splitOptions[0].id);
      } else if (!e.shiftKey && k === ',') setModal('settings');
      else if (e.shiftKey && k === 'i' && !isMac) hub.toggleDevTools();
      else if (!e.shiftKey && /^[1-9]$/.test(e.key) && active[Number(e.key) - 1]) select(active[Number(e.key) - 1].id);
      else if (e.key === 'Tab' && e.ctrlKey && ordered.length > 1) {
        const i = Math.max(0, ordered.findIndex((s) => s.id === selectedId));
        select(ordered[(i + (e.shiftKey ? -1 : 1) + ordered.length) % ordered.length].id);
      } else handled = false;
      if (handled) {
        e.preventDefault();
        e.stopPropagation();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [active, ordered, selectedId, select, selected, side, splitOptions]);

  const showInfo = selected && (!selected.managed || !selected.ranThisRun);
  const fontSize = prefs?.fontSize ?? 13;
  const gitFolder = selected ? selected.worktreePath || selected.cwd : '';
  const openPath = selected ? (openFiles[selected.id] ?? null) : null;
  const openFile = (p: string) => selected && setOpenFiles((o) => ({ ...o, [selected.id]: p }));
  const closeFile = () =>
    selected &&
    setOpenFiles((o) => {
      const n = { ...o };
      delete n[selected.id];
      return n;
    });
  // Text goes into the terminal as a paste, so new lines don't send it; the user adds the request and presses Enter.
  const askClaude = selected?.managed && selected.alive ? (text: string) => {
    hub.write(selected.id, '\x1b[200~' + text + '\x1b[201~');
    focusTerminalSoon();
  } : undefined;
  const restoreItems = restore.map((id) => sessions.find((s) => s.id === id)).filter((s): s is HubSession => !!s && !s.alive);

  return (
    <div className={`app ${isMac ? 'mac' : 'win'}`}>
      <header className="titlebar">
        <div className="brand">
          <Logo />
          <span>iAgentHub</span>
        </div>
        <div className="counts">
          {workingCount > 0 && (
            <span className="count working">
              <i />
              Working: {workingCount}
            </span>
          )}
          {attention.length > 0 && (
            <button className="count waiting" onClick={jumpToAttention} title="Go to the instance that needs you">
              <i />
              Needs you: {attention.length}
            </button>
          )}
        </div>
        <div className="drag-space" />
        <UsageMeter />
        <button className="tb-btn" onClick={() => setModal('history')} title={`${MOD}+Shift+H`}>
          Past conversations
        </button>
        <button className="tb-btn icon" onClick={() => setModal('settings')} title={`Settings (${MOD}+,)`} aria-label="Settings">
          <svg width="15" height="15" viewBox="0 0 16 16" aria-hidden="true">
            <path
              d="M8 5.4a2.6 2.6 0 1 0 0 5.2 2.6 2.6 0 0 0 0-5.2zm5.6 3.4.1-.8-.1-.8 1.5-1.2-1.5-2.6-1.8.7a5 5 0 0 0-1.4-.8L10.1 1.4H7l-.3 1.9a5 5 0 0 0-1.4.8l-1.8-.7L2 6l1.5 1.2-.1.8.1.8L2 10l1.5 2.6 1.8-.7c.4.3.9.6 1.4.8l.3 1.9h3.1l.3-1.9c.5-.2 1-.5 1.4-.8l1.8.7L15.2 10z"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.2"
              strokeLinejoin="round"
            />
          </svg>
        </button>
        <button className="tb-btn primary" onClick={() => openNew()} title={`${MOD}+Shift+N`}>
          <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true"><path d="M6 1.5v9M1.5 6h9" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" /></svg>
          New instance
        </button>
      </header>

      <div className="body">
        <aside className="sidebar">
          <div className="groups">
            <Group title="Active" count={active.length}>
              {activeGroups.map((g) => (
                <div key={g.name} className="project-group">
                  {activeGroups.length > 1 && (
                    <div className="project-label">
                      <span className="truncate">{g.name}</span>
                      <button className="icon-btn subtle" title={`New instance in ${g.name}`} aria-label={`New instance in ${g.name}`} onClick={() => openNew(g.items[0].cwd)}>
                        <svg width="10" height="10" viewBox="0 0 12 12"><path d="M6 1.5v9M1.5 6h9" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" /></svg>
                      </button>
                    </div>
                  )}
                  {g.items.map((s) => (
                    <SessionRow key={s.id} s={s} index={active.indexOf(s)} selected={s.id === selectedId} side={s.id === side?.id} onClick={() => select(s.id)} />
                  ))}
                </div>
              ))}
            </Group>
            <Group title="Outside iAgentHub" count={external.length}>
              {external.map((s) => (
                <SessionRow key={s.id} s={s} selected={s.id === selectedId} onClick={() => select(s.id)} />
              ))}
            </Group>
            <Group title="Closed" count={closed.length}>
              {closed.map((s) => (
                <SessionRow key={s.id} s={s} selected={s.id === selectedId} onClick={() => select(s.id)} />
              ))}
            </Group>
            {ordered.length === 0 && <p className="sidebar-empty">Instances you start show up here.</p>}
          </div>
          <StatusFooter hooks={hooks} onSettings={() => setModal('settings')} />
        </aside>

        <main className="main">
          {selected && (
            <SessionHeader
              s={selected}
              splitOptions={splitOptions}
              splitOn={!!side}
              onSplit={(id) => {
                setSplitId(id);
                focusTerminalSoon();
              }}
              onUnsplit={() => {
                setSplitId(null);
                focusTerminalSoon();
              }}
              onGit={() => setModal('git')}
              onFiles={() => setFilesOn((f) => !f)}
              filesOn={filesOn}
              onResume={() => void resumeSelected(selected)}
              onError={setToast}
              access={(() => {
                const g = accessState?.grants.filter((x) => x.hubId === selected.id) ?? [];
                return g.length ? { count: g.length, until: Math.max(...g.map((x) => x.until)) } : undefined;
              })()}
              onAccess={() => {
                setSettingsSection('access');
                setModal('settings');
              }}
            />
          )}
          {restoreItems.length > 0 && (
            <div className="restore-bar">
              <span>
                {restoreItems.length === 1
                  ? `"${displayName(restoreItems[0])}" was open when iAgentHub closed.`
                  : `${restoreItems.length} instances were open when iAgentHub closed.`}
              </span>
              <button
                className="btn small primary"
                onClick={() => {
                  setRestore([]);
                  void hub.restoreAll(sizeRef.current.cols, sizeRef.current.rows).catch((e) => setToast(errorText(e)));
                }}
              >
                Reopen {restoreItems.length === 1 ? 'it' : 'all'}
              </button>
              <button
                className="btn small ghost"
                onClick={() => {
                  setRestore([]);
                  void hub.restoreDismiss();
                }}
              >
                Not now
              </button>
            </div>
          )}
          <div className="work">
          <div className={`stage ${side ? 'split' : ''}`}>
            {terminals.map((s) => (
              <TerminalPane
                key={s.id}
                id={s.id}
                visible={s.id === selectedId || s.id === side?.id}
                slot={side ? (s.id === side.id ? 'right' : 'left') : 'full'}
                fontSize={fontSize}
                onSize={(cols, rows) => {
                  if (s.id === selectedId) sizeRef.current = { cols, rows };
                }}
              />
            ))}
            {side && (
              <SideHeader
                s={side}
                onSwap={() => {
                  const cur = selectedId;
                  setSelectedId(side.id);
                  setSplitId(cur);
                  focusTerminalSoon();
                }}
                onClose={() => setSplitId(null)}
              />
            )}
            {side && <div className="split-divider" aria-hidden="true" />}
            {showInfo && <InfoPanel s={selected} onResume={() => void resumeSelected(selected)} />}
            {selected && selected.managed && selected.ranThisRun && !selected.alive && (
              <div className={`ended-bar ${side ? 'half' : ''}`}>
                <span>This instance is closed. The conversation is saved.</span>
                <button className="btn small primary" onClick={() => void resumeSelected(selected)}>
                  Continue
                </button>
              </div>
            )}
            {!selected && <EmptyState onNew={() => openNew()} onHistory={() => setModal('history')} />}
          </div>
          {selected && openPath && (
            <EditorPane key={selected.id + openPath} sessionId={selected.id} path={openPath} fontSize={fontSize} onAsk={askClaude} onClose={closeFile} />
          )}
          {selected && filesOn && gitFolder && (
            <FilesPanel s={selected} folder={gitFolder} openPath={openPath} onOpen={openFile} onClose={() => setFilesOn(false)} />
          )}
          </div>
        </main>
      </div>

      {toast && (
        <div className="toast" role="status">
          {toast}
        </div>
      )}

      {modal === 'new' && (
        <NewSessionModal
          sessions={sessions}
          initialCwd={newCwd}
          onClose={() => {
            setModal(null);
            focusTerminalSoon();
          }}
          onCreate={async (o) => {
            const id = await hub.create({ ...o, ...sizeRef.current });
            setModal(null);
            select(id);
          }}
        />
      )}
      {modal === 'history' && (
        <HistoryModal
          sessions={sessions}
          onClose={() => {
            setModal(null);
            focusTerminalSoon();
          }}
          onSelect={(id) => {
            setModal(null);
            select(id);
          }}
          onResume={async (item) => {
            const id = await hub.resume({ claudeSessionId: item.sessionId, cwd: item.cwd, ...sizeRef.current });
            const ext = sessions.find((s) => !s.managed && s.claudeSessionId === item.sessionId);
            if (ext) await hub.remove(ext.id);
            setModal(null);
            select(id);
          }}
        />
      )}
      {modal === 'settings' && prefs && (
        <SettingsModal
          prefs={prefs}
          hooks={hooks}
          version={version}
          onPrefs={updatePrefs}
          onHooks={setHooks}
          initialSection={settingsSection}
          onClose={() => {
            setSettingsSection(undefined);
            setModal(null);
            focusTerminalSoon();
          }}
        />
      )}
      {modal === 'setup' && (
        <SetupModal
          onOpenSection={(sec) => {
            void hub.setPrefs({ setupSeen: true }).then(setPrefs);
            setSettingsSection(sec);
            setModal('settings');
          }}
          onClose={() => {
            setModal(null);
            void hub.setPrefs({ setupSeen: true }).then(setPrefs);
            focusTerminalSoon();
          }}
        />
      )}
      {accessState && accessState.pending.length > 0 && (
        <AccessPrompt key={accessState.pending[0].id} req={accessState.pending[0]} more={accessState.pending.length - 1} onDone={setAccessState} />
      )}
      {modal === 'git' && gitFolder && (
        <GitModal
          cwd={gitFolder}
          onSetup={() => {
            setSettingsSection('setup');
            setModal('settings');
          }}
          onAsk={
            askClaude
              ? (t) => {
                  askClaude(t);
                  setTimeout(() => selected && hub.write(selected.id, '\r'), 150);
                  setModal(null);
                }
              : undefined
          }
          onClose={() => {
            setModal(null);
            focusTerminalSoon();
          }}
          onAskClaude={
            selected?.managed && selected.alive
              ? () => {
                  hub.write(selected.id, COMMIT_REQUEST);
                  setTimeout(() => hub.write(selected.id, '\r'), 120);
                  setModal(null);
                  focusTerminalSoon();
                }
              : undefined
          }
        />
      )}
    </div>
  );
}
