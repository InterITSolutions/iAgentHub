import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { AgentChoice, AgentKind, DevicePeer, FolderCheck, GitState, HistoryItem, HubSession, NewChatOptions, ProjectInfo, RoutePreview, SearchHit } from '../shared/types';
import { AgentBadge, AgentPicker, AGENT_LABEL, useCodexState, useGeminiState } from './Agents';
import { useRoles } from './Roles';
import { llmModel, OwnLlmFacts, ownLlmOf, useLlms } from './OwnLlm';
import { chatAgent } from '../shared/router';
import { errorText, hub, isMac } from './api';
import { DeleteManyModal, PickBar, PickBox, type DeleteItem } from './Picks';
import { pickRow, shownPicks } from './pickRows';
import { finishDictating } from './Dictation';
import { TaskBox, useTaskFiles } from './TaskBox';
import { ConfirmButton } from './ui';
import { dateLabel, displayName, firstLine, folderName } from './util';

/** Open dialogs, newest last: Escape closes only the one on top. */
const openModals: symbol[] = [];

export function Modal({ title, onClose, children, wide, className, onEscape }: { title: string; onClose: () => void; children: ReactNode; wide?: boolean; className?: string; /** Takes Esc first: true when it did something with it, and the dialog stays open. */ onEscape?: (e: KeyboardEvent) => boolean }) {
  const escRef = useRef(onEscape);
  escRef.current = onEscape;
  useEffect(() => {
    const me = Symbol(title);
    openModals.push(me);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && openModals[openModals.length - 1] === me) {
        if (escRef.current?.(e)) return;
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      openModals.splice(openModals.indexOf(me), 1);
    };
  }, [onClose, title]);
  return (
    <div className="scrim" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className={`modal ${wide ? 'wide' : ''} ${className ?? ''}`} role="dialog" aria-modal="true" aria-label={title}>
        <div className="modal-head">
          <h2>{title}</h2>
          <button className="icon-btn" onClick={onClose} aria-label="Close">
            <svg width="14" height="14" viewBox="0 0 14 14"><path d="M3 3l8 8M11 3l-8 8" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" /></svg>
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}

let historyPromise: Promise<HistoryItem[]> | null = null;
function loadHistory(fresh = false) {
  if (fresh || !historyPromise) historyPromise = hub.history().catch(() => []);
  return historyPromise;
}

/** What is about to be deleted for good. */
export interface DeleteTarget {
  sessionId: string;
  agent?: AgentKind;
  title: string;
  /** Open in an instance here: it is closed first. */
  open?: boolean;
  working?: boolean;
}

/** Asks before a conversation is deleted for good, then deletes it. */
export function DeleteConversationModal({ target, onClose, onDeleted }: { target: DeleteTarget; onClose: () => void; onDeleted?: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const go = async () => {
    setBusy(true);
    setError('');
    try {
      await hub.deleteConversation(target.sessionId, target.agent);
      onDeleted?.();
      onClose();
    } catch (e) {
      setError(errorText(e));
      setBusy(false);
    }
  };
  return (
    <Modal title="Delete this conversation for good?" onClose={() => !busy && onClose()} className="confirm-delete">
      <div className="form">
        <div className="del-what">
          <AgentBadge agent={target.agent} />
          <b className="truncate">{target.title}</b>
        </div>
        <p className="set-desc">
          Everything in it is deleted from this computer: what you wrote, every answer and what {AGENT_LABEL[target.agent ?? 'claude']} kept about it. It can not be continued or restored afterwards.
        </p>
        {target.open && <p className={target.working ? 'form-error' : 'set-desc'}>{target.working ? 'It is working right now. ' : ''}Its instance is closed first.</p>}
        <p className="set-desc">A copy on another computer paired in Settings → Devices stays there, and is not brought back here.</p>
        {error && <p className="form-error">{error}</p>}
        <div className="form-actions">
          <button type="button" className="btn ghost" autoFocus onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button type="button" className="btn danger" onClick={() => void go()} disabled={busy}>
            {busy ? 'Deleting…' : 'Delete for good'}
          </button>
        </div>
      </div>
    </Modal>
  );
}

/** Right-click menu of a past conversation. */
function ConvMenu({ x, y, title, hidden, onRemove, onRestore, onDelete, onClose }: { x: number; y: number; title: string; hidden?: boolean; onRemove: () => void; onRestore: () => void; onDelete: () => void; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const down = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose();
    };
    // On top of the dialog: Escape closes the menu, not the dialog under it.
    const me = Symbol('menu');
    openModals.push(me);
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || openModals[openModals.length - 1] !== me) return;
      e.stopPropagation();
      onClose();
    };
    window.addEventListener('mousedown', down);
    window.addEventListener('keydown', key, true);
    return () => {
      window.removeEventListener('mousedown', down);
      window.removeEventListener('keydown', key, true);
      openModals.splice(openModals.indexOf(me), 1);
    };
  }, [onClose]);
  return (
    <div ref={ref} className="group-menu conv-menu" style={{ left: Math.min(x, window.innerWidth - 250), top: Math.min(y, window.innerHeight - 130) }} role="menu">
      <div className="group-menu-title truncate">{title}</div>
      {hidden ? (
        <button className="group-menu-item" role="menuitem" autoFocus onClick={onRestore}>
          Put back in the list
        </button>
      ) : (
        <button className="group-menu-item" role="menuitem" autoFocus onClick={onRemove} title="Hides it here. Nothing is deleted; it comes back when you continue it, or under Show removed.">
          Remove from list
        </button>
      )}
      <button className="group-menu-item danger" role="menuitem" onClick={onDelete}>
        Delete for good…
      </button>
    </div>
  );
}

const sameFolder = (a: string, b: string) => a.replace(/[\\/]+$/, '').toLowerCase() === b.replace(/[\\/]+$/, '').toLowerCase();

export function NewSessionModal({
  sessions,
  initialCwd,
  onClose,
  onCreate,
  onRemote,
}: {
  sessions: HubSession[];
  initialCwd?: string;
  onClose: () => void;
  onRemote: (peerId: string, id: string) => void;
  onCreate: (o: Omit<NewChatOptions, 'cols' | 'rows'>) => Promise<void>;
}) {
  const [choice, setChoice] = useState<AgentChoice>();
  const [defaultAgent, setDefaultAgent] = useState<AgentKind>('claude');
  const [autoStart, setAutoStart] = useState(false);
  const roles = useRoles();
  const [roleId, setRoleId] = useState('');
  const role = roles?.find((r) => r.id === roleId);
  const [peers, setPeers] = useState<DevicePeer[]>([]);
  const [peerId, setPeerId] = useState('');
  const [model, setModel] = useState('');
  const llms = useLlms();
  const online = peers.filter((p) => p.online);
  const target = online.find((p) => p.id === peerId);
  useEffect(() => {
    void hub.devices().then((st) => setPeers(st.peers));
    return hub.onDevices((st) => setPeers(st.peers));
  }, []);
  const [codex] = useCodexState();
  const [gemini] = useGeminiState();
  const [kind, setKind] = useState<'project' | 'new' | 'none'>('project');
  const [newName, setNewName] = useState('');
  const [newIn, setNewIn] = useState('');
  const [cwd, setCwd] = useState(initialCwd ?? '');
  const [name, setName] = useState('');
  const [prompt, setPrompt] = useState('');
  const files = useTaskFiles();
  const [preview, setPreview] = useState<(RoutePreview & { key: string }) | null>(null);
  const [previewAttempt, retryPreview] = useState(0);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [projects, setProjects] = useState<ProjectInfo[] | null>(null);
  const [root, setRoot] = useState('');
  const [used, setUsed] = useState<Map<string, number>>(new Map());
  const [find, setFind] = useState('');
  const [git, setGit] = useState<GitState | null>(null);
  /** What the folder in the field is, once looked at; `of` is the text it was looked up for. */
  const [folder, setFolder] = useState<(FolderCheck & { of: string }) | null>(null);
  const [making, setMaking] = useState(false);
  const [worktree, setWorktree] = useState(false);
  const [worktreeTouched, setWorktreeTouched] = useState(false);
  const [gitBusy, setGitBusy] = useState(false);
  const promptRef = useRef<HTMLTextAreaElement>(null);
  const localChoice = chatAgent(choice, role?.agent, autoStart ? 'auto' : defaultAgent);
  const auto = !peerId && localChoice === 'auto';
  const routeFolder = kind === 'project' ? cwd.trim() : undefined;
  const routePrompt = prompt.trim().slice(0, 20_000);
  const previewKey = JSON.stringify([routeFolder, routePrompt, previewAttempt]);
  const route = preview?.key === previewKey ? preview : null;
  // With Auto, the texts below name the agent it chose (until it has chosen, the default one).
  const agent = peerId
    ? (choice && choice !== 'auto' ? choice : defaultAgent)
    : (localChoice === 'auto' ? route?.agent ?? defaultAgent : localChoice);

  useEffect(() => {
    if (!auto) return;
    let active = true;
    let request = 0;
    const refresh = () => {
      const current = ++request;
      void hub.routePreview(routePrompt, routeFolder).then(
        (result) => { if (active && request === current) setPreview({ ...result, key: previewKey }); },
        (e) => { if (active && request === current) setPreview({ agent: null, reason: errorText(e), key: previewKey }); },
      );
    };
    const timer = setTimeout(refresh, 250);
    const unsubscribe = hub.onUsage(refresh);
    return () => {
      active = false;
      clearTimeout(timer);
      unsubscribe();
    };
  }, [auto, routePrompt, routeFolder, previewKey]);

  useEffect(() => {
    void hub.info().then((i) => {
      setRoot(i.projectsRoot);
      setCwd((c) => c || i.lastCwd || i.projectsRoot || i.home);
    });
    void hub.projects().then(setProjects);
    void hub.prefs().then((p) => {
      setDefaultAgent(p.defaultAgent ?? 'claude');
      setAutoStart(!!p.autoStart);
    });
    void loadHistory(true).then((items) => {
      const m = new Map<string, number>();
      for (const s of sessions) m.set(s.cwd.toLowerCase(), Math.max(m.get(s.cwd.toLowerCase()) ?? 0, s.updatedAt));
      for (const i of items) m.set(i.cwd.toLowerCase(), Math.max(m.get(i.cwd.toLowerCase()) ?? 0, i.mtime));
      setUsed(m);
    });
    promptRef.current?.focus();
  }, []);

  // Is the folder there? One on another computer is that computer's business.
  useEffect(() => {
    const of = cwd.trim();
    if (peerId || !of) return setFolder(null);
    let live = true;
    const t = setTimeout(() => void hub.checkFolder(of).then((r) => live && setFolder({ ...r, of }), () => live && setFolder(null)), 200);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [cwd, peerId]);
  const looked = kind === 'project' && !peerId && folder?.of === cwd.trim() ? folder : null;
  const toMake = !!looked && !looked.exists && !looked.problem;
  // Just a name written there means the folder in the projects folder.
  const place = looked?.exists ? looked.path : cwd.trim();

  // Git status of the chosen folder decides whether a separate working copy is possible.
  useEffect(() => {
    setGit(null);
    if (!place) return;
    const t = setTimeout(() => void hub.git(place).then(setGit).catch(() => setGit(null)), 250);
    return () => clearTimeout(t);
  }, [place]);

  const makeNow = async () => {
    setMaking(true);
    setError('');
    try {
      setCwd((await hub.makeFolder(cwd.trim())).path);
      setFolder(null);
      void hub.projects().then(setProjects);
    } catch (e) {
      setError(errorText(e));
    }
    setMaking(false);
  };

  const running = useMemo(() => sessions.filter((s) => s.managed && s.alive && place && sameFolder(s.cwd, place)), [sessions, place]);

  useEffect(() => {
    if (!worktreeTouched) setWorktree(!!git?.isRepo && running.length > 0);
  }, [git, running.length, worktreeTouched]);

  const lastUsed = (p: string) => {
    let t = 0;
    const low = p.toLowerCase();
    for (const [k, v] of used) if (k === low || k.startsWith(low + '\\') || k.startsWith(low + '/')) t = Math.max(t, v);
    return t;
  };

  const shown = useMemo(() => {
    if (!projects) return [];
    const q = find.trim().toLowerCase();
    return projects
      .filter((p) => !q || p.name.toLowerCase().includes(q))
      .map((p) => ({ p, t: lastUsed(p.path) }))
      .sort((a, b) => b.t - a.t || a.p.name.localeCompare(b.p.name))
      .map((x) => x.p);
  }, [projects, find, used]);

  const runningIn = (p: string) => sessions.filter((s) => s.managed && s.alive && (sameFolder(s.cwd, p) || s.cwd.toLowerCase().startsWith(p.toLowerCase() + '\\') || s.cwd.toLowerCase().startsWith(p.toLowerCase() + '/'))).length;

  const pick = async () => {
    const p = await hub.pickFolder(cwd || undefined);
    if (p) setCwd(p);
  };

  const pickNewIn = async () => {
    const p = await hub.pickFolder(newIn.trim() || root || undefined, 'Choose where to create the project');
    if (p) setNewIn(p);
  };

  const enableGit = async () => {
    setGitBusy(true);
    setError('');
    try {
      setGit(await hub.gitInit(place));
      void hub.projects().then(setProjects);
    } catch (e) {
      setError(errorText(e));
    }
    setGitBusy(false);
  };

  const ready = kind === 'none' || (kind === 'new' ? !!newName.trim() : !!cwd.trim());

  const submit = async () => {
    if (!ready || busy || (auto && !route?.agent)) return;
    setBusy(true);
    setError('');
    try {
      // Still speaking: the last words belong to the task as well.
      // Looked at from now on: a file that fails while the last words are written must not be missed.
      const saved = files.ready();
      saved.catch(() => {});
      await finishDictating(promptRef.current);
      await saved;
      const added = await files.ready();
      const task = (promptRef.current?.value ?? prompt).trim();
      if (peerId) {
        if (added.length) throw new Error('Files can only be added to a chat on this computer. Remove them, or choose This computer.');
        if (!target) throw new Error('The other computer is offline.');
        const id = await hub.remoteChatStart(peerId, { cwd: cwd.trim(), agent, model, name, prompt: task });
        onRemote(peerId, id);
        return;
      }
      if (!auto && agent === 'gemini' && gemini && !gemini.installed) throw new Error('Gemini (the Antigravity CLI) is not installed yet. Install it in Settings → Claude, Codex and Gemini, then start the instance.');
      if (!auto && agent === 'codex' && codex && !codex.installed) throw new Error('Codex is not installed yet. Install it in Settings → Claude, Codex and Gemini, then start the instance.');
      let dir = kind === 'none' ? await hub.chatFolder() : kind === 'new' ? await hub.newProject(newName, newIn.trim() || undefined) : cwd.trim();
      if (kind === 'project') {
        const f = await hub.checkFolder(dir);
        if (f.problem) throw new Error(f.problem);
        // A folder is only made after the window said so: a typing mistake must not become a folder.
        if (!f.exists && !toMake) {
          setFolder({ ...f, of: dir });
          setBusy(false);
          return;
        }
        dir = f.exists ? f.path : (await hub.makeFolder(dir)).path;
        if (!f.exists) setCwd(dir);
      }
      // Made now: if starting fails, the next try uses the same folder.
      if (kind === 'new') {
        setCwd(dir);
        setKind('project');
      }
      const own = !auto && localChoice === 'claude' ? ownLlmOf(llms, model) : undefined;
      await onCreate({ cwd: dir, name: name.trim() || undefined, prompt: task || undefined, files: added.length ? added : undefined, worktree: kind === 'project' && worktree && !!git?.isRepo, agent: localChoice, expectedAgent: auto ? route?.agent ?? undefined : undefined, roleId: role?.id, model: own ? llmModel(own) : undefined });
    } catch (e) {
      setError(errorText(e));
      if (auto) retryPreview((n) => n + 1);
      setBusy(false);
    }
  };

  return (
    <Modal title="New instance" onClose={() => !busy && onClose()} wide>
      <form
        className="form"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        {(online.length > 0 || peerId) && (
          <label className="field">
            <span>Run on</span>
            <select value={peerId} disabled={busy} onChange={(e) => {
              setPeerId(e.target.value);
              setKind('project');
              setError('');
            }}>
              <option value="">This computer</option>
              {peerId && !target && <option value={peerId} disabled>Offline</option>}
              {online.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
            {peerId && <small className="muted">Choose an existing project. It uses the copy on the other computer. Approve requests there. To find that computer ready also when its window is closed or after a restart, turn on Keep running in the background and Start when you sign in there (Settings → General).</small>}
          </label>
        )}
        <div className="field agent-field">
          <span>Agent</span>
          <AgentPicker value={agent} onChange={(a) => { setChoice(a); setModel(''); setError(''); }} codex={codex} remote={!!peerId}
            auto={{ selected: auto, choose: () => { setChoice('auto'); setError(''); retryPreview((n) => n + 1); } }} />
          {auto && <small className="muted" aria-live="polite">{route?.reason ?? 'Checking which agent can start...'}</small>}
          {!peerId && !auto && agent === 'codex' && codex?.installed && codex.loggedIn === false && <span className="warn-inline">Codex is not signed in; it asks you to sign in when it starts.</span>}
          {!peerId && !auto && agent === 'gemini' && gemini?.installed && gemini.loggedIn === false && <span className="warn-inline">Gemini is not signed in; it asks you to sign in with Google when it starts.</span>}
        </div>
        {!peerId && !auto && localChoice === 'claude' && llms.length > 0 && (
          <label className="field">
            <span>Model</span>
            <select value={ownLlmOf(llms, model) ? model : ''} disabled={busy} onChange={(e) => setModel(e.target.value)}>
              <option value="">Claude (Anthropic)</option>
              {llms.map((l) => (
                <option key={l.id} value={llmModel(l)}>
                  {l.name}: own LLM, {l.model}
                </option>
              ))}
            </select>
            {ownLlmOf(llms, model) && <OwnLlmFacts short />}
          </label>
        )}
        {!peerId && !!roles?.length && (
          <label className="field">
            <span>Role (optional)</span>
            <select value={roleId} disabled={busy} onChange={(e) => {
              setRoleId(e.target.value);
              setChoice((previous) => previous === 'auto' ? previous : undefined);
              setError('');
            }}>
              <option value="">No role</option>
              {roles.map((r) => <option key={r.id} value={r.id}>{r.name}{r.readOnly ? ' (only reads)' : ''}</option>)}
            </select>
            {role && <small className="muted truncate-2" title={role.instructions}>{role.instructions}</small>}
          </label>
        )}

        {peerId ? (
          <label className="field">
            <span>Model (optional)</span>
            <input value={model} placeholder="Agent default" maxLength={80} onChange={(e) => setModel(e.target.value)} />
          </label>
        ) : (
        <div className="field">
          <span>Where</span>
          <div className="segmented small new-kind" role="radiogroup" aria-label="Where it works">
            {(
              [
                ['project', 'Project'],
                ['new', 'New project'],
                ['none', 'No project'],
              ] as const
            ).map(([k, l]) => (
              <button type="button" key={k} role="radio" aria-checked={kind === k} className={kind === k ? 'on' : ''} onClick={() => setKind(k)}>
                {l}
              </button>
            ))}
          </div>
          {kind === 'none' && <p className="muted small">Just a question or a chat. It works in an empty folder of its own, away from your projects.</p>}
        </div>
        )}

        {kind === 'new' && (
          <>
          <label className="field">
            <span>Project name</span>
            <input value={newName} onChange={(e) => setNewName(e.target.value)} placeholder="E.g. Website" spellCheck={false} maxLength={80} />
          </label>
          <label className="field">
            <span>Create it in</span>
            <div className="folder-row">
              <input value={newIn} onChange={(e) => setNewIn(e.target.value)} placeholder={root || 'The projects folder'} spellCheck={false} />
              <button type="button" className="btn" onClick={() => void pickNewIn()}>
                Browse…
              </button>
            </div>
            <small className="muted">
              A new folder is made there when the instance starts.
              {newIn.trim() && !sameFolder(newIn.trim(), root) ? ' Outside the projects folder it is not in the project list; choose it with Browse next time.' : ''}
            </small>
          </label>
          </>
        )}

        {kind === 'project' && (
        <>
        <div className="field">
          <div className="field-head">
            <span>Project</span>
            {projects && projects.length > 6 && (
              <input className="mini-search" placeholder="Find a project" value={find} onChange={(e) => setFind(e.target.value)} spellCheck={false} />
            )}
          </div>
          {projects === null && <p className="muted small">Loading projects…</p>}
          {projects !== null && projects.length === 0 && (
            <p className="muted small">
              No projects in {root || 'the projects folder'}. Pick a folder below, or change the projects folder in Settings.
            </p>
          )}
          {!peerId && projects !== null && find.trim() && !projects.some((p) => p.name.toLowerCase() === find.trim().toLowerCase()) && (
            <div className="folder-row">
              <button
                type="button"
                className="btn small"
                onClick={() => {
                  setNewName(find.trim());
                  setKind('new');
                }}
              >
                Create project “{find.trim()}”
              </button>
            </div>
          )}
          {shown.length > 0 && (
            <div className="projects">
              {shown.map((p) => {
                const n = peerId ? 0 : runningIn(p.path);
                return (
                  <button type="button" key={p.path} className={`project ${sameFolder(p.path, cwd) ? 'on' : ''}`} title={p.path} onClick={() => setCwd(p.path)}>
                    <span className="project-name">{p.name}</span>
                    <span className="project-tags">
                      {n > 0 && <span className="tag run">{n} running</span>}
                      {p.git && <span className="tag">git</span>}
                    </span>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        <label className="field">
          <span>Folder</span>
          <div className="folder-row">
            <input value={cwd} onChange={(e) => setCwd(e.target.value)} spellCheck={false} />
            <button type="button" className="btn" onClick={pick}>
              Browse…
            </button>
          </div>
          {!peerId && <small className="muted">Write a new folder here and iAgentHub creates it. Just a name goes into {root || 'the projects folder'}.</small>}
        </label>
        {looked?.problem && <p className="form-error">{looked.problem}</p>}
        {looked && toMake && (
          <div className="folder-new" role="status">
            <span>
              <strong>This folder does not exist yet.</strong>
              <small>{looked.path} is created when the instance starts, and it works there.</small>
            </span>
            <button type="button" className="btn small" disabled={making || busy} onClick={() => void makeNow()}>
              {making ? 'Creating…' : 'Create folder now'}
            </button>
          </div>
        )}

        {!peerId && running.length > 0 && (
          <div className="warn">
            <strong>{running.length === 1 ? `"${displayName(running[0])}" is already working in this folder.` : `${running.length} instances are already working in this folder.`}</strong>{' '}
            {git?.isRepo
              ? 'A separate working copy keeps them from changing the same files at the same time.'
              : 'If both change the same files, they can overwrite each other’s work. Turn on Git to give each one its own working copy.'}
          </div>
        )}

        {!peerId && <div className="option">
          <label className={`check ${git?.isRepo ? '' : 'disabled'}`}>
            <input
              type="checkbox"
              checked={worktree && !!git?.isRepo}
              disabled={!git?.isRepo}
              onChange={(e) => {
                setWorktreeTouched(true);
                setWorktree(e.target.checked);
              }}
            />
            <span>
              Separate working copy
              <small>
                {git?.isRepo
                  ? `${AGENT_LABEL[agent]} works on its own branch in .claude/worktrees, so parallel instances don’t touch each other’s files.`
                  : git?.available === false
                    ? looked && !looked.exists
                      ? 'For a folder that exists and has Git.'
                      : 'Needs Git, which is not installed on this computer.'
                    : 'Needs Git in this project.'}
              </small>
            </span>
          </label>
          {git && git.available && !git.isRepo && cwd.trim() && (
            <button type="button" className="btn small" disabled={gitBusy} onClick={() => void enableGit()}>
              {gitBusy ? 'Turning on…' : 'Turn on Git'}
            </button>
          )}
        </div>}

        </>
        )}

        <TaskBox
          box={promptRef}
          label="First task"
          value={prompt}
          onChange={setPrompt}
          placeholder={kind === 'none' ? 'E.g. How does DNS caching work?' : 'E.g. Fix the login on the sign-up page. You can leave this empty.'}
          files={files}
          noFiles={peerId ? 'Files can only be added to a chat on this computer.' : busy ? 'The chat is starting.' : undefined}
          onSubmit={() => void submit()}
        />
        <label className="field">
          <span>Name in the list</span>
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder={`Leave empty and ${auto ? (route?.agent ? AGENT_LABEL[route.agent] : 'the agent') : AGENT_LABEL[agent]} names it`} />
        </label>
        {error && <p className="form-error">{error}</p>}
        <div className="form-actions">
          <span className="hint">{isMac ? '⌘' : 'Ctrl'}+Enter starts it</span>
          <button type="button" className="btn ghost" disabled={busy} onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="btn primary" disabled={!ready || busy || (!!peerId && !target) || (auto && !route?.agent)}>
            {busy ? 'Starting…' : toMake ? 'Create folder and start' : 'Start instance'}
          </button>
        </div>
      </form>
    </Modal>
  );
}

export function HistoryModal({
  sessions,
  onClose,
  onResume,
  onSelect,
}: {
  sessions: HubSession[];
  onClose: () => void;
  onResume: (item: { sessionId: string; cwd: string; agent?: AgentKind }) => Promise<void>;
  onSelect: (id: string) => void;
}) {
  const [agentFilter, setAgentFilter] = useState<'all' | AgentKind>('all');
  const [items, setItems] = useState<HistoryItem[] | null>(null);
  const [q, setQ] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [hits, setHits] = useState<SearchHit[] | null>(null);
  const [searching, setSearching] = useState(false);
  const [showRemoved, setShowRemoved] = useState(false);
  const [menu, setMenu] = useState<{ x: number; y: number; item: { sessionId: string; agent?: AgentKind; hidden?: boolean; title: string } } | null>(null);
  const [deleting, setDeleting] = useState<DeleteTarget | null>(null);
  /** Several being selected; null while not. */
  const [picks, setPicks] = useState<ReadonlySet<string> | null>(null);
  const lastPick = useRef<string | null>(null);
  const [deletingMany, setDeletingMany] = useState<DeleteItem[] | null>(null);

  useEffect(() => {
    void loadHistory(true).then(setItems);
  }, []);

  // Full-text search through every conversation, a moment after typing stops.
  useEffect(() => {
    const query = q.trim();
    setHits(null);
    if (query.length < 2) {
      setSearching(false);
      return;
    }
    setSearching(true);
    let live = true;
    const t = setTimeout(() => {
      void hub
        .search(query)
        .then((r) => live && setHits(r))
        .catch(() => live && setHits([]))
        .finally(() => live && setSearching(false));
    }, 380);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [q]);

  const openIn = useMemo(() => {
    const m = new Map<string, HubSession>();
    for (const s of sessions) if (s.managed && s.alive && s.claudeSessionId) m.set(s.claudeSessionId.toLowerCase(), s);
    return m;
  }, [sessions]);

  const removedCount = useMemo(() => (items ?? []).filter((i) => i.hidden).length, [items]);
  const filtered = useMemo(() => {
    if (!items) return [];
    const terms = q.toLowerCase().split(/\s+/).filter(Boolean);
    const mine = (agentFilter === 'all' ? items : items.filter((i) => (i.agent ?? 'claude') === agentFilter)).filter((i) => !!i.hidden === showRemoved);
    if (!terms.length) return mine;
    return mine.filter((i) => {
      const hay = `${i.title ?? ''} ${i.firstPrompt ?? ''} ${i.lastPrompt ?? ''} ${i.cwd}`.toLowerCase();
      return terms.every((t) => hay.includes(t));
    });
  }, [items, q, agentFilter, showRemoved]);

  const textHits = useMemo(() => {
    if (!hits) return [];
    const shownIds = new Set(filtered.map((f) => f.sessionId));
    return hits.filter((h) => !shownIds.has(h.sessionId) && !!h.hidden === showRemoved && (agentFilter === 'all' || (h.agent ?? 'claude') === agentFilter));
  }, [hits, filtered, agentFilter, showRemoved]);

  // Open ones are closed or deleted from the list of chats, not here.
  const pickable = [...filtered, ...(q.trim().length >= 2 ? textHits : [])].filter((i) => !openIn.has(i.sessionId.toLowerCase()));
  const pickIds = pickable.map((i) => i.sessionId);
  const pickedIds = shownPicks(pickIds, picks);
  const click = (e: { shiftKey: boolean; ctrlKey: boolean; metaKey: boolean }, i: { sessionId: string; cwd: string; agent?: AgentKind }) => {
    if (!picks && !e.shiftKey && !e.ctrlKey && !e.metaKey) return void choose(i);
    if (!pickIds.includes(i.sessionId)) return;
    setPicks(pickRow(pickIds, new Set(pickedIds), i.sessionId, picks ? lastPick.current : null, e.shiftKey));
    lastPick.current = i.sessionId;
  };
  const hidePicked = async () => {
    setError('');
    const chosen = pickable.filter((i) => picks?.has(i.sessionId));
    const r = await Promise.allSettled(chosen.map((i) => hub.historyHide(i.sessionId, i.agent, !showRemoved)));
    const done = new Set(chosen.filter((_, k) => r[k].status === 'fulfilled').map((i) => i.sessionId));
    const flip = <T extends { sessionId: string; hidden?: boolean }>(x: T[] | null) => (x ? x.map((i) => (done.has(i.sessionId) ? { ...i, hidden: !showRemoved || undefined } : i)) : x);
    setItems(flip);
    setHits(flip);
    setPicks(null);
    void loadHistory(true);
    const bad = r.find((x): x is PromiseRejectedResult => x.status === 'rejected');
    if (bad) setError(errorText(bad.reason));
  };

  const choose = async (i: { sessionId: string; cwd: string; agent?: AgentKind }) => {
    const open = openIn.get(i.sessionId.toLowerCase());
    if (open) {
      onSelect(open.id);
      return;
    }
    setBusy(i.sessionId);
    setError('');
    try {
      await onResume(i);
    } catch (e) {
      setError(errorText(e));
      setBusy(null);
    }
  };

  const gone = (id: string) => {
    setItems((x) => (x ? x.filter((i) => i.sessionId !== id) : x));
    setHits((x) => (x ? x.filter((i) => i.sessionId !== id) : x));
    void loadHistory(true);
  };

  const setHidden = async (id: string, agent: AgentKind | undefined, hidden: boolean) => {
    setMenu(null);
    setError('');
    try {
      await hub.historyHide(id, agent, hidden);
      setItems((x) => (x ? x.map((i) => (i.sessionId === id ? { ...i, hidden: hidden || undefined } : i)) : x));
      setHits((x) => (x ? x.map((i) => (i.sessionId === id ? { ...i, hidden: hidden || undefined } : i)) : x));
      void loadHistory(true);
    } catch (e) {
      setError(errorText(e));
    }
  };

  const openMenu = (e: { preventDefault: () => void; clientX: number; clientY: number }, item: { sessionId: string; agent?: AgentKind; hidden?: boolean; title: string }) => {
    e.preventDefault();
    setMenu({ x: e.clientX, y: e.clientY, item });
  };

  // The same menu as a right-click, for those who do not right-click.
  const del = (item: { sessionId: string; agent?: AgentKind; hidden?: boolean; title: string }) => (
    <button
      className="btn small ghost hi-delete"
      title="Remove from list or delete (also with a right-click)"
      aria-label="More"
      onClick={(e) => {
        const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
        openMenu({ preventDefault: () => e.preventDefault(), clientX: r.right - 240, clientY: r.bottom + 4 }, item);
      }}
    >
      ⋯
    </button>
  );

  const action = (id: string) => {
    const open = openIn.get(id.toLowerCase());
    return <span className={`hi-action ${open ? 'open' : ''}`}>{busy === id ? 'Opening…' : open ? 'Already open' : 'Continue'}</span>;
  };

  return (
    <>
    <Modal
      title="Past conversations"
      onClose={onClose}
      wide
      onEscape={(e) => {
        if (!picks) return false;
        e.stopPropagation();
        setPicks(null);
        return true;
      }}
    >
      <div className="history">
        <div className="history-top">
          <input className="search" autoFocus placeholder="Search titles, tasks, folders and everything you and the agents wrote" value={q} onChange={(e) => setQ(e.target.value)} />
          <div className="segmented small">
            {(
              [
                ['all', 'All'],
                ['claude', 'Claude'],
                ['codex', 'Codex'],
                ['gemini', 'Gemini'],
              ] as const
            ).map(([v, l]) => (
              <button key={v} className={agentFilter === v ? 'on' : ''} onClick={() => setAgentFilter(v)}>
                {l}
              </button>
            ))}
          </div>
          {(removedCount > 0 || showRemoved) && (
            <button className={`btn small ghost ${showRemoved ? 'on' : ''}`} onClick={() => setShowRemoved((v) => !v)} title="Conversations you removed from this list. They are still saved.">
              {showRemoved ? 'Back to the list' : `Show removed (${removedCount})`}
            </button>
          )}
          {!picks && pickIds.length > 0 && (
            <button className="btn small ghost" onClick={() => setPicks(new Set())} title={`Select several to remove or delete them together. Also with ${isMac ? '⌘' : 'Ctrl'}+click.`}>
              Select
            </button>
          )}
        </div>
        {error && <p className="form-error">{error}</p>}
        <div className="history-list">
          {items === null && <p className="muted pad">Loading conversations…</p>}
          {items !== null && filtered.length === 0 && !q && <p className="muted pad">{showRemoved ? 'No removed conversations.' : 'No saved conversations yet.'}</p>}
          {filtered.map((i) => {
            const title = i.title || firstLine(i.firstPrompt, 90) || 'Untitled';
            const detail = i.title ? firstLine(i.lastPrompt || i.firstPrompt, 140) : firstLine(i.lastPrompt, 140);
            const it = { sessionId: i.sessionId, agent: i.agent, hidden: i.hidden, title };
            return (
              <div key={i.sessionId} className={`history-row ${pickedIds.includes(i.sessionId) ? 'picked' : ''}`} onContextMenu={(e) => !openIn.has(i.sessionId.toLowerCase()) && openMenu(e, it)}>
              <button className="history-item" onClick={(e) => click(e, i)} disabled={busy !== null || (!!picks && openIn.has(i.sessionId.toLowerCase()))} aria-pressed={picks ? pickedIds.includes(i.sessionId) : undefined}>
                <span className="hi-title">
                  {picks && !openIn.has(i.sessionId.toLowerCase()) && <PickBox on={pickedIds.includes(i.sessionId)} />}
                  <AgentBadge agent={i.agent} />
                  {title}
                </span>
                {detail && detail !== title && <span className="hi-detail">{detail}</span>}
                <span className="hi-meta">
                  <span title={i.cwd}>{folderName(i.cwd)}</span>
                  <span>{dateLabel(i.mtime)}</span>
                </span>
                {(!picks || openIn.has(i.sessionId.toLowerCase())) && action(i.sessionId)}
              </button>
              {!picks && !openIn.has(i.sessionId.toLowerCase()) && del(it)}
              </div>
            );
          })}
          {q.trim().length >= 2 && (
            <>
              <h4 className="list-label">
                In the conversation text
                {searching && <span className="muted"> · searching…</span>}
              </h4>
              {!searching && hits && textHits.length === 0 && <p className="muted pad">{filtered.length ? 'Nothing else found.' : 'Nothing found.'}</p>}
              {textHits.map((h) => (
                <div key={h.sessionId} className={`history-row ${pickedIds.includes(h.sessionId) ? 'picked' : ''}`} onContextMenu={(e) => !openIn.has(h.sessionId.toLowerCase()) && openMenu(e, { sessionId: h.sessionId, agent: h.agent, hidden: h.hidden, title: h.title || 'Untitled' })}>
                <button className="history-item" onClick={(e) => click(e, h)} disabled={busy !== null || (!!picks && openIn.has(h.sessionId.toLowerCase()))} aria-pressed={picks ? pickedIds.includes(h.sessionId) : undefined}>
                  <span className="hi-title">
                    {picks && !openIn.has(h.sessionId.toLowerCase()) && <PickBox on={pickedIds.includes(h.sessionId)} />}
                    <AgentBadge agent={h.agent} />
                    {h.title || 'Untitled'}
                  </span>
                  <span className="hi-detail snippet">{h.snippet}</span>
                  <span className="hi-meta">
                    <span title={h.cwd}>{folderName(h.cwd)}</span>
                    <span>{dateLabel(h.mtime)}</span>
                    <span>
                      {h.matches} {h.matches === 1 ? 'match' : 'matches'}
                    </span>
                  </span>
                  {(!picks || openIn.has(h.sessionId.toLowerCase())) && action(h.sessionId)}
                </button>
                {!picks && !openIn.has(h.sessionId.toLowerCase()) && del({ sessionId: h.sessionId, agent: h.agent, hidden: h.hidden, title: h.title || 'Untitled' })}
                </div>
              ))}
            </>
          )}
        </div>
        {picks && (
          <PickBar count={pickedIds.length} total={pickIds.length} onAll={() => setPicks(new Set(pickIds))} onNone={() => setPicks(new Set())} onCancel={() => setPicks(null)}>
            <button className="btn small ghost" disabled={!pickedIds.length} onClick={() => void hidePicked()} title={showRemoved ? undefined : 'Hides them here. Nothing is deleted; they come back when you continue them, or under Show removed.'}>
              {showRemoved ? 'Put back in the list' : 'Remove from list'}
            </button>
            <button
              className="btn small danger"
              disabled={!pickedIds.length}
              onClick={() =>
                setDeletingMany(
                  pickable
                    .filter((i) => picks.has(i.sessionId))
                    .map((i) => ({ sessionId: i.sessionId, agent: i.agent, title: i.title || firstLine('firstPrompt' in i ? i.firstPrompt : '', 90) || 'Untitled' })),
                )
              }
            >
              Delete for good…
            </button>
          </PickBar>
        )}
      </div>
    </Modal>
    {menu && (
      <ConvMenu
        x={menu.x}
        y={menu.y}
        title={menu.item.title}
        hidden={menu.item.hidden}
        onClose={() => setMenu(null)}
        onRemove={() => void setHidden(menu.item.sessionId, menu.item.agent, true)}
        onRestore={() => void setHidden(menu.item.sessionId, menu.item.agent, false)}
        onDelete={() => {
          setDeleting({ sessionId: menu.item.sessionId, agent: menu.item.agent, title: menu.item.title });
          setMenu(null);
        }}
      />
    )}
    {deleting && <DeleteConversationModal target={deleting} onClose={() => setDeleting(null)} onDeleted={() => gone(deleting.sessionId)} />}
    {deletingMany && (
      <DeleteManyModal
        items={deletingMany}
        onClose={() => setDeletingMany(null)}
        onDeleted={(list) => {
          for (const i of list) if (i.sessionId) gone(i.sessionId);
          setPicks(null);
        }}
      />
    )}
    </>
  );
}
