import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { AgentKind, GitState, HistoryItem, HubSession, ProjectInfo, SearchHit } from '../shared/types';
import { AgentBadge, AgentPicker, AGENT_LABEL, useCodexState } from './Agents';
import { errorText, hub, isMac } from './api';
import { ConfirmButton } from './ui';
import { dateLabel, displayName, firstLine, folderName } from './util';

export function Modal({ title, onClose, children, wide, className }: { title: string; onClose: () => void; children: ReactNode; wide?: boolean; className?: string }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [onClose]);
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

const sameFolder = (a: string, b: string) => a.replace(/[\\/]+$/, '').toLowerCase() === b.replace(/[\\/]+$/, '').toLowerCase();

export function NewSessionModal({
  sessions,
  initialCwd,
  onClose,
  onCreate,
}: {
  sessions: HubSession[];
  initialCwd?: string;
  onClose: () => void;
  onCreate: (o: { cwd: string; name?: string; prompt?: string; worktree?: boolean; agent: AgentKind }) => Promise<void>;
}) {
  const [agent, setAgent] = useState<AgentKind>('claude');
  const [codex] = useCodexState();
  const [kind, setKind] = useState<'project' | 'new' | 'none'>('project');
  const [newName, setNewName] = useState('');
  const [newIn, setNewIn] = useState('');
  const [cwd, setCwd] = useState(initialCwd ?? '');
  const [name, setName] = useState('');
  const [prompt, setPrompt] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [projects, setProjects] = useState<ProjectInfo[] | null>(null);
  const [root, setRoot] = useState('');
  const [used, setUsed] = useState<Map<string, number>>(new Map());
  const [find, setFind] = useState('');
  const [git, setGit] = useState<GitState | null>(null);
  const [worktree, setWorktree] = useState(false);
  const [worktreeTouched, setWorktreeTouched] = useState(false);
  const [gitBusy, setGitBusy] = useState(false);
  const promptRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    void hub.info().then((i) => {
      setRoot(i.projectsRoot);
      setCwd((c) => c || i.lastCwd || i.projectsRoot || i.home);
    });
    void hub.projects().then(setProjects);
    void hub.prefs().then((p) => setAgent(p.defaultAgent ?? 'claude'));
    void loadHistory(true).then((items) => {
      const m = new Map<string, number>();
      for (const s of sessions) m.set(s.cwd.toLowerCase(), Math.max(m.get(s.cwd.toLowerCase()) ?? 0, s.updatedAt));
      for (const i of items) m.set(i.cwd.toLowerCase(), Math.max(m.get(i.cwd.toLowerCase()) ?? 0, i.mtime));
      setUsed(m);
    });
    promptRef.current?.focus();
  }, []);

  // Git status of the chosen folder decides whether a separate working copy is possible.
  useEffect(() => {
    setGit(null);
    if (!cwd.trim()) return;
    const t = setTimeout(() => void hub.git(cwd.trim()).then(setGit).catch(() => setGit(null)), 250);
    return () => clearTimeout(t);
  }, [cwd]);

  const running = useMemo(() => sessions.filter((s) => s.managed && s.alive && cwd.trim() && sameFolder(s.cwd, cwd.trim())), [sessions, cwd]);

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
      setGit(await hub.gitInit(cwd.trim()));
      void hub.projects().then(setProjects);
    } catch (e) {
      setError(errorText(e));
    }
    setGitBusy(false);
  };

  const ready = kind === 'none' || (kind === 'new' ? !!newName.trim() : !!cwd.trim());

  const submit = async () => {
    if (!ready || busy) return;
    setBusy(true);
    setError('');
    try {
      if (agent === 'codex' && codex && !codex.installed) throw new Error('Codex is not installed yet. Install it in Settings → Claude and Codex, then start the instance.');
      const dir = kind === 'none' ? await hub.chatFolder() : kind === 'new' ? await hub.newProject(newName, newIn.trim() || undefined) : cwd.trim();
      // Made now: if starting fails, the next try uses the same folder.
      if (kind === 'new') {
        setCwd(dir);
        setKind('project');
      }
      await onCreate({ cwd: dir, name: name.trim() || undefined, prompt: prompt.trim() || undefined, worktree: kind === 'project' && worktree && !!git?.isRepo, agent });
    } catch (e) {
      setError(errorText(e));
      setBusy(false);
    }
  };

  return (
    <Modal title="New instance" onClose={onClose} wide>
      <form
        className="form"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <div className="field agent-field">
          <span>Agent</span>
          <AgentPicker value={agent} onChange={setAgent} codex={codex} />
          {agent === 'codex' && codex?.installed && codex.loggedIn === false && <span className="warn-inline">Codex is not signed in; it asks you to sign in when it starts.</span>}
        </div>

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
          {projects !== null && projects.length > 0 && shown.length === 0 && (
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
                const n = runningIn(p.path);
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
        </label>

        {running.length > 0 && (
          <div className="warn">
            <strong>{running.length === 1 ? `"${displayName(running[0])}" is already working in this folder.` : `${running.length} instances are already working in this folder.`}</strong>{' '}
            {git?.isRepo
              ? 'A separate working copy keeps them from changing the same files at the same time.'
              : 'If both change the same files, they can overwrite each other’s work. Turn on Git to give each one its own working copy.'}
          </div>
        )}

        <div className="option">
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
                    ? 'Needs Git, which is not installed on this computer.'
                    : 'Needs Git in this project.'}
              </small>
            </span>
          </label>
          {git && git.available && !git.isRepo && cwd.trim() && (
            <button type="button" className="btn small" disabled={gitBusy} onClick={() => void enableGit()}>
              {gitBusy ? 'Turning on…' : 'Turn on Git'}
            </button>
          )}
        </div>

        </>
        )}

        <label className="field">
          <span>First task</span>
          <textarea
            ref={promptRef}
            rows={3}
            value={prompt}
            placeholder={kind === 'none' ? 'E.g. How does DNS caching work?' : 'E.g. Fix the login on the sign-up page. You can leave this empty.'}
            onChange={(e) => setPrompt(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
                e.preventDefault();
                void submit();
              }
            }}
          />
        </label>
        <label className="field">
          <span>Name in the list</span>
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder={`Leave empty and ${AGENT_LABEL[agent]} names it`} />
        </label>
        {error && <p className="form-error">{error}</p>}
        <div className="form-actions">
          <span className="hint">{isMac ? '⌘' : 'Ctrl'}+Enter starts it</span>
          <button type="button" className="btn ghost" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="btn primary" disabled={!ready || busy}>
            {busy ? 'Starting…' : 'Start instance'}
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

  const filtered = useMemo(() => {
    if (!items) return [];
    const terms = q.toLowerCase().split(/\s+/).filter(Boolean);
    const mine = agentFilter === 'all' ? items : items.filter((i) => (i.agent ?? 'claude') === agentFilter);
    if (!terms.length) return mine;
    return mine.filter((i) => {
      const hay = `${i.title ?? ''} ${i.firstPrompt ?? ''} ${i.lastPrompt ?? ''} ${i.cwd}`.toLowerCase();
      return terms.every((t) => hay.includes(t));
    });
  }, [items, q, agentFilter]);

  const textHits = useMemo(() => {
    if (!hits) return [];
    const shownIds = new Set(filtered.map((f) => f.sessionId));
    return hits.filter((h) => !shownIds.has(h.sessionId) && (agentFilter === 'all' || (h.agent ?? 'claude') === agentFilter));
  }, [hits, filtered, agentFilter]);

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

  const remove = async (id: string) => {
    setError('');
    try {
      await hub.deleteConversation(id);
      setItems((x) => (x ? x.filter((i) => i.sessionId !== id) : x));
      setHits((x) => (x ? x.filter((i) => i.sessionId !== id) : x));
      void loadHistory(true);
    } catch (e) {
      setError(errorText(e));
    }
  };

  // Codex conversations are only read here; deleting them is left to Codex.
  const del = (id: string, agent?: AgentKind) =>
    openIn.has(id.toLowerCase()) ? null : agent === 'codex' ? (
      // Same width as the Delete button, so the rows line up.
      <button className="btn small hi-delete" style={{ visibility: 'hidden' }} tabIndex={-1} aria-hidden="true">
        Delete
      </button>
    ) : (
      <ConfirmButton
        label="Delete"
        confirmLabel="Move to Recycle Bin?"
        title="Deletes this conversation. It goes to the Recycle Bin, so it can still be restored from there."
        danger
        className="small hi-delete"
        onConfirm={() => void remove(id)}
      />
    );

  const action = (id: string) => {
    const open = openIn.get(id.toLowerCase());
    return <span className={`hi-action ${open ? 'open' : ''}`}>{busy === id ? 'Opening…' : open ? 'Already open' : 'Continue'}</span>;
  };

  return (
    <Modal title="Past conversations" onClose={onClose} wide>
      <div className="history">
        <div className="history-top">
          <input className="search" autoFocus placeholder="Search titles, tasks, folders and everything you and the agents wrote" value={q} onChange={(e) => setQ(e.target.value)} />
          <div className="segmented small">
            {(
              [
                ['all', 'All'],
                ['claude', 'Claude'],
                ['codex', 'Codex'],
              ] as const
            ).map(([v, l]) => (
              <button key={v} className={agentFilter === v ? 'on' : ''} onClick={() => setAgentFilter(v)}>
                {l}
              </button>
            ))}
          </div>
        </div>
        {error && <p className="form-error">{error}</p>}
        <div className="history-list">
          {items === null && <p className="muted pad">Loading conversations…</p>}
          {items !== null && filtered.length === 0 && !q && <p className="muted pad">No saved conversations yet.</p>}
          {filtered.map((i) => {
            const title = i.title || firstLine(i.firstPrompt, 90) || 'Untitled';
            const detail = i.title ? firstLine(i.lastPrompt || i.firstPrompt, 140) : firstLine(i.lastPrompt, 140);
            return (
              <div key={i.sessionId} className="history-row">
              <button className="history-item" onClick={() => void choose(i)} disabled={busy !== null}>
                <span className="hi-title">
                  <AgentBadge agent={i.agent} />
                  {title}
                </span>
                {detail && detail !== title && <span className="hi-detail">{detail}</span>}
                <span className="hi-meta">
                  <span title={i.cwd}>{folderName(i.cwd)}</span>
                  <span>{dateLabel(i.mtime)}</span>
                </span>
                {action(i.sessionId)}
              </button>
              {del(i.sessionId, i.agent)}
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
                <div key={h.sessionId} className="history-row">
                <button className="history-item" onClick={() => void choose(h)} disabled={busy !== null}>
                  <span className="hi-title">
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
                  {action(h.sessionId)}
                </button>
                {del(h.sessionId, h.agent)}
                </div>
              ))}
            </>
          )}
        </div>
      </div>
    </Modal>
  );
}
