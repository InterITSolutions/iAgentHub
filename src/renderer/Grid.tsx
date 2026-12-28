import { AutoPicker } from './TeamPlan';
import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import type { AgentKind, GitState, HubSession, ProjectInfo, TeamModel } from '../shared/types';
import { AgentBadge, AgentPicker, AGENT_LABEL, useCodexState, useGeminiState } from './Agents';
import { asAgent } from '../shared/agents';
import { errorText, hub, isMac } from './api';
import { Modal } from './Modals';
import { displayName, folderName, statusLine } from './util';

export const MAX_PANES = 8;
export type GridMode = 'grid' | 'columns' | 'rows';

const HEAD = 30;

/**
 * Where each of n terminals goes. "grid" fills rows of up to 4 (2 → side by side, 4 → 2×2, 6 → 3×2);
 * a shorter last row stretches its terminals across the full width.
 */
export function gridBoxes(n: number, mode: GridMode): { cell: CSSProperties; head: CSSProperties; term: CSSProperties }[] {
  let cols = n;
  if (mode === 'rows') cols = 1;
  else if (mode === 'grid') cols = n <= 3 ? n : n === 4 ? 2 : n <= 6 ? 3 : 4;
  const rows = Math.ceil(n / cols);
  const out: { cell: CSSProperties; head: CSSProperties; term: CSSProperties }[] = [];
  for (let i = 0; i < n; i++) {
    const r = Math.floor(i / cols);
    const inRow = r === rows - 1 ? n - r * cols : cols;
    const c = i - r * cols;
    const left = (c / inRow) * 100;
    const width = 100 / inRow;
    const top = (r / rows) * 100;
    const height = 100 / rows;
    const pct = (v: number) => `${v}%`;
    out.push({
      cell: { left: pct(left), width: pct(width), top: pct(top), height: pct(height) },
      head: { left: pct(left), width: pct(width), top: pct(top), height: HEAD },
      term: { left: pct(left), width: pct(width), top: `calc(${pct(top)} + ${HEAD}px)`, height: `calc(${pct(height)} - ${HEAD}px)`, right: 'auto', bottom: 'auto' },
    });
  }
  return out;
}

/** The bar on top of each terminal in the grid. */
export function CellHead({
  s,
  style,
  focused,
  onFocus,
  onMaximize,
  onRemove,
  onContinue,
  removeLabel = 'Take it out of this view (it keeps running)',
}: {
  /** What the button that takes it out says (in another window: back to the main one). */
  removeLabel?: string;
  s: HubSession;
  style: CSSProperties;
  focused: boolean;
  onFocus: () => void;
  onMaximize: () => void;
  onRemove: () => void;
  onContinue: () => void;
}) {
  return (
    <div className={`cell-head s-${s.status} ${focused ? 'focused' : ''}`} style={style} onMouseDown={onFocus}>
      <span className="signal-dot" />
      <AgentBadge agent={s.agent} compact />
      <span className="cell-title truncate" title={`${displayName(s)}\n${s.worktreePath || s.cwd}`}>
        {displayName(s)}
      </span>
      <span className="cell-status truncate" title={statusLine(s)}>
        {statusLine(s)}
      </span>
      {!s.alive && (
        <button className="btn small primary cell-continue" onClick={onContinue}>
          Continue
        </button>
      )}
      <button className="icon-btn subtle" onClick={onMaximize} title="Show only this one" aria-label="Show only this one">
        <svg width="13" height="13" viewBox="0 0 14 14"><path d="M2.5 5.5v-3h3M8.5 2.5h3v3M11.5 8.5v3h-3M5.5 11.5h-3v-3" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" /></svg>
      </button>
      <button className="icon-btn subtle" onClick={onRemove} title={removeLabel} aria-label={removeLabel}>
        <svg width="12" height="12" viewBox="0 0 14 14"><path d="M3 3l8 8M11 3l-8 8" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" /></svg>
      </button>
    </div>
  );
}

/** Above the grid: layout, a message for every terminal in it, back to one. */
export function GridBar({
  panes,
  mode,
  onMode,
  onSendAll,
  onSingle,
  onReview,
  promptMenu,
}: {
  panes: HubSession[];
  mode: GridMode;
  onMode: (m: GridMode) => void;
  onSendAll: (text: string) => void;
  onSingle: () => void;
  onReview: () => void;
  /** Saved prompts for all of them (the PromptMenu, made by the caller). */
  promptMenu: ReactNode;
}) {
  const [text, setText] = useState('');
  const alive = panes.filter((p) => p.alive).length;
  const working = panes.filter((p) => p.status === 'working').length;
  const waiting = panes.filter((p) => p.status === 'waiting' || p.status === 'error').length;
  const send = () => {
    const t = text.trim();
    if (!t || !alive) return;
    onSendAll(t);
    setText('');
  };
  return (
    <div className="grid-bar">
      <span className="grid-count">
        {panes.length} side by side
        {working > 0 && <span className="gb-working"> · {working} working</span>}
        {waiting > 0 && <span className="gb-waiting"> · {waiting} need you</span>}
      </span>
      <div className="segmented small" role="radiogroup" aria-label="Layout">
        {(
          [
            ['grid', 'Grid'],
            ['columns', 'Columns'],
            ['rows', 'Rows'],
          ] as const
        ).map(([v, l]) => (
          <button key={v} role="radio" aria-checked={mode === v} className={mode === v ? 'on' : ''} onClick={() => onMode(v)}>
            {l}
          </button>
        ))}
      </div>
      <form
        className="send-all"
        onSubmit={(e) => {
          e.preventDefault();
          send();
        }}
      >
        <input
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder={alive ? `Message to all ${alive} running here, e.g. "Commit your work"` : 'None of these is running'}
          disabled={!alive}
          spellCheck={false}
        />
        <button className="btn small" type="submit" disabled={!text.trim() || !alive}>
          Send to all
        </button>
      </form>
      {promptMenu}
      <button className="btn small ghost" onClick={onReview} title="See each one's branch, merge the finished ones, ask one to review the others">
        Review and merge
      </button>
      <button className="btn small ghost" onClick={onSingle} title={`${isMac ? '⌘' : 'Ctrl'}+Shift+D`}>
        One terminal
      </button>
    </div>
  );
}

/** Picks terminals to add next to the current one. */
export function ViewMenu({
  options,
  full,
  onAdd,
  onAddAll,
  onClose,
}: {
  options: HubSession[];
  full: boolean;
  onAdd: (id: string) => void;
  onAddAll: () => void;
  onClose: () => void;
}) {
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
      {options.length === 0 && <div className="split-menu-empty">Start another instance first (New instance or Team), then pick it here.</div>}
      {full && <div className="split-menu-empty">{MAX_PANES} is the most that fit. Take one out first.</div>}
      {!full &&
        options.map((o) => (
          <button key={o.id} role="menuitem" className={`split-opt s-${o.status}`} onClick={() => onAdd(o.id)}>
            <i />
            <AgentBadge agent={o.agent} compact />
            <span className="truncate">{displayName(o)}</span>
          </button>
        ))}
      {!full && options.length > 1 && (
        <button role="menuitem" className="split-opt all" onClick={onAddAll}>
          Show all running ({Math.min(MAX_PANES, options.length + 1)})
        </button>
      )}
    </div>
  );
}

interface Member {
  key: number;
  agent: AgentKind;
  task: string;
}

let memberKey = 1;

/** Starts several instances on one project at once, each with its own task, and shows them side by side. */
export function TeamModal({
  initialCwd,
  onClose,
  onStart,
  onStartManaged,
}: {
  initialCwd?: string;
  onClose: () => void;
  onStart: (o: { cwd: string; name?: string; worktree: boolean; members: { agent: AgentKind; task: string; name?: string }[] }) => Promise<void>;
  /** A manager agent that plans the team with the user and then leads it. */
  onStartManaged: (o: { cwd: string; name: string; agent: AgentKind; model: string; prompt: string; auto?: { servers: string[] } }) => Promise<void>;
}) {
  /** Works on its own: the servers it may use; null when it is off. */
  const [auto, setAuto] = useState<string[] | null>(null);
  /** Different tasks, or one task done by several agents to compare, or a team led by a manager. */
  const [mode, setMode] = useState<'tasks' | 'compare' | 'manager'>('tasks');
  const [models, setModels] = useState<TeamModel[]>([]);
  /** agent|model of the manager. */
  const [managerModel, setManagerModel] = useState('claude|claude-opus-5-5');
  const [goal, setGoal] = useState('');
  const [same, setSame] = useState('');
  const [rivals, setRivals] = useState<AgentKind[]>(['claude', 'codex']);
  const [cwd, setCwd] = useState(initialCwd ?? '');
  const [name, setName] = useState('');
  const [projects, setProjects] = useState<ProjectInfo[] | null>(null);
  const [git, setGit] = useState<GitState | null>(null);
  const [worktree, setWorktree] = useState(true);
  const [codex] = useCodexState();
  const [gemini] = useGeminiState();
  const [members, setMembers] = useState<Member[]>([
    { key: memberKey++, agent: 'claude', task: '' },
    { key: memberKey++, agent: 'claude', task: '' },
  ]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const firstRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    void hub
      .teamModels()
      .then(setModels)
      .catch(() => setModels([]));
    void hub.info().then((i) => setCwd((c) => c || i.lastCwd || i.projectsRoot || i.home));
    void hub.projects().then(setProjects);
    void hub.prefs().then((p) => {
      const a = p.defaultAgent ?? 'claude';
      setMembers((m) => m.map((x) => ({ ...x, agent: a })));
    });
    firstRef.current?.focus();
  }, []);

  useEffect(() => {
    setGit(null);
    if (!cwd.trim()) return;
    const t = setTimeout(() => void hub.git(cwd.trim()).then(setGit).catch(() => setGit(null)), 250);
    return () => clearTimeout(t);
  }, [cwd]);

  const recent = useMemo(() => (projects ?? []).slice(0, 12), [projects]);
  const set = (key: number, patch: Partial<Member>) => setMembers((m) => m.map((x) => (x.key === key ? { ...x, ...patch } : x)));
  const compare = mode === 'compare';
  const managed = mode === 'manager';
  const ready: { agent: AgentKind; task: string; name?: string }[] = compare
    ? same.trim()
      ? rivals.map((a, i) => ({ agent: a, task: same.trim(), name: `${name.trim() || 'Compare'} · ${AGENT_LABEL[a]}${rivals.filter((x) => x === a).length > 1 ? ` ${rivals.slice(0, i + 1).filter((x) => x === a).length}` : ''}` }))
      : []
    : members.filter((m) => m.task.trim()).map((m) => ({ agent: m.agent, task: m.task.trim() }));
  const codexMissing = ready.some((m) => m.agent === 'codex') && codex && !codex.installed;
  const geminiMissing = ready.some((m) => m.agent === 'gemini') && gemini && !gemini.installed;

  const start = async () => {
    if (managed) {
      if (busy || !cwd.trim()) return;
      if (!name.trim()) return setError('Give the team a name.');
      if (git && (!git.isRepo || !git.commits.length)) return setError('A team with a manager needs Git in this project, so each one works on its own branch. Turn on Git above, or pick another project.');
      setBusy(true);
      setError('');
      try {
        const [a, ...m] = managerModel.split('|');
        await onStartManaged({ cwd: cwd.trim(), name: name.trim(), agent: asAgent(a), model: m.join('|'), prompt: goal.trim(), ...(auto ? { auto: { servers: auto } } : {}) });
      } catch (e) {
        setError(errorText(e));
        setBusy(false);
      }
      return;
    }
    if (busy || !cwd.trim() || !ready.length) return;
    if (geminiMissing) {
      setError('Gemini (the Antigravity CLI) is not installed yet. Install it in Settings → Claude, Codex and Gemini, or pick another agent for those tasks.');
      return;
    }
    if (codexMissing) {
      setError('Codex is not installed yet. Install it in Settings → Claude, Codex and Gemini, or pick Claude for those tasks.');
      return;
    }
    if (compare && (!git?.isRepo || !git.commits.length)) {
      setError('Comparing needs Git in this project, so each one works on its own copy and you keep the better one. Turn on Git above, or pick another project.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await onStart({ cwd: cwd.trim(), name: name.trim() || undefined, worktree: compare || (worktree && !!git?.isRepo), members: ready });
    } catch (e) {
      setError(errorText(e));
      setBusy(false);
    }
  };

  return (
    <Modal title="Start a team" onClose={onClose} wide className="team-modal">
      <form
        className="form"
        onSubmit={(e) => {
          e.preventDefault();
          void start();
        }}
      >
        <div className="team-mode">
          <div className="segmented" role="radiogroup" aria-label="Kind of team">
            <button type="button" role="radio" aria-checked={mode === 'tasks'} className={mode === 'tasks' ? 'on' : ''} onClick={() => setMode('tasks')}>
              Different tasks
            </button>
            <button type="button" role="radio" aria-checked={compare} className={compare ? 'on' : ''} onClick={() => setMode('compare')}>
              One task, compare
            </button>
            <button type="button" role="radio" aria-checked={managed} className={managed ? 'on' : ''} onClick={() => setMode('manager')}>
              With a manager
            </button>
          </div>
          <p className="set-desc">
            {managed
              ? 'You talk the work through with a manager agent. It proposes the team: who does what, with which agent and model. You change the plan or accept it, and the whole team starts. Each one works on its own branch and reports to the manager, which brings the work together; you merge it at the end.'
              : compare
              ? 'The same task goes to each agent you pick (Claude, Codex, Gemini), each in its own copy of the project. They work side by side; you look at both results and merge the better one.'
              : 'Several instances work on the same project at once, each on its own task. They open side by side, so you can follow all of them and send them one message together.'}
          </p>
        </div>
        <label className="field">
          <span>Project folder</span>
          <div className="folder-row">
            <input value={cwd} onChange={(e) => setCwd(e.target.value)} spellCheck={false} />
            <button
              type="button"
              className="btn"
              onClick={async () => {
                const p = await hub.pickFolder(cwd || undefined);
                if (p) setCwd(p);
              }}
            >
              Browse…
            </button>
          </div>
          {recent.length > 0 && (
            <div className="chips">
              {recent.map((p) => (
                <button type="button" key={p.path} className={`chip ${cwd.toLowerCase() === p.path.toLowerCase() ? 'on' : ''}`} onClick={() => setCwd(p.path)} title={p.path}>
                  {p.name}
                </button>
              ))}
            </div>
          )}
        </label>

        {compare && (
          <div className="field">
            <span>Task for all of them</span>
            <textarea
              autoFocus
              rows={3}
              value={same}
              placeholder="E.g. Make the search on the products page faster"
              onChange={(e) => setSame(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
                  e.preventDefault();
                  void start();
                }
              }}
            />
            <div className="rivals">
              {rivals.map((a, i) => (
                <span key={i} className="rival">
                  <AgentPicker value={a} onChange={(v) => setRivals((r) => r.map((x, j) => (j === i ? v : x)))} codex={codex} />
                  {rivals.length > 2 && (
                    <button type="button" className="icon-btn subtle" aria-label="Remove" onClick={() => setRivals((r) => r.filter((_, j) => j !== i))}>
                      <svg width="12" height="12" viewBox="0 0 14 14"><path d="M3 3l8 8M11 3l-8 8" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" /></svg>
                    </button>
                  )}
                </span>
              ))}
              {rivals.length < 4 && (
                <button type="button" className="btn small ghost" onClick={() => setRivals((r) => [...r, r[r.length - 1] === 'claude' ? 'codex' : r[r.length - 1] === 'codex' ? 'gemini' : 'claude'])}>
                  Add one more
                </button>
              )}
            </div>
          </div>
        )}
        {managed && (
          <>
            <div className="field">
              <span>Manager</span>
              <select className="team-select" value={managerModel} onChange={(e) => setManagerModel(e.target.value)}>
                {(models.length ? models : [{ agent: 'claude' as const, model: 'claude-opus-5-5', label: 'Claude Opus 5.5', note: '' }]).map((m) => (
                  <option key={`${m.agent}|${m.model}`} value={`${m.agent}|${m.model}`}>
                    {m.label}
                  </option>
                ))}
              </select>
              <small className="muted">
                {models.find((m) => `${m.agent}|${m.model}` === managerModel)?.note ?? ''} The manager plans and organizes; it does not write the code.
                {managerModel.startsWith('codex|') ? ' Codex may ask you to allow its calls to iAgentHub.' : ''}
              </small>
            </div>
            <label className="field">
              <span>What should the team do?</span>
              <textarea
                autoFocus
                rows={4}
                value={goal}
                placeholder="E.g. Add online payment to the shop. You can leave this empty and tell the manager in its terminal."
                onChange={(e) => setGoal(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
                    e.preventDefault();
                    void start();
                  }
                }}
              />
              <small className="muted">The manager talks it through with you first. Nothing else starts until you accept its plan.</small>
            </label>
            <AutoPicker value={auto} onChange={setAuto} />
            {git && <GitStart git={git} cwd={cwd.trim()} why="A team with a manager needs Git in this project, so each one works on its own branch." onDone={(st) => { setGit(st); setError(''); }} />}
          </>
        )}
        {mode === 'tasks' && (
        <div className="field">
          <span>Tasks, one per instance</span>
          <div className="members">
            {members.map((m, i) => (
              <div key={m.key} className="member">
                <span className="member-n">{i + 1}</span>
                <AgentPicker value={m.agent} onChange={(a) => set(m.key, { agent: a })} codex={codex} />
                <textarea
                  ref={i === 0 ? firstRef : undefined}
                  rows={2}
                  value={m.task}
                  placeholder={i === 0 ? 'E.g. Write tests for the login page' : i === 1 ? 'E.g. Review the API for security problems' : 'Another task'}
                  onChange={(e) => set(m.key, { task: e.target.value })}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
                      e.preventDefault();
                      void start();
                    }
                  }}
                />
                {members.length > 1 && (
                  <button type="button" className="icon-btn subtle" aria-label={`Remove task ${i + 1}`} onClick={() => setMembers((x) => x.filter((y) => y.key !== m.key))}>
                    <svg width="12" height="12" viewBox="0 0 14 14"><path d="M3 3l8 8M11 3l-8 8" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" /></svg>
                  </button>
                )}
              </div>
            ))}
          </div>
          {members.length < MAX_PANES && (
            <button type="button" className="btn small ghost add-member" onClick={() => setMembers((x) => [...x, { key: memberKey++, agent: x[x.length - 1]?.agent ?? 'claude', task: '' }])}>
              Add a task
            </button>
          )}
        </div>
        )}

        {mode === 'tasks' && (
        <div className="option">
          <label className={`check ${git?.isRepo ? '' : 'disabled'}`}>
            <input type="checkbox" checked={worktree && !!git?.isRepo} disabled={!git?.isRepo} onChange={(e) => setWorktree(e.target.checked)} />
            <span>
              A separate working copy for each
              <small>
                {git?.isRepo
                  ? 'Each one works on its own branch, so they don’t change the same files at the same time. You merge the branches when they are done.'
                  : 'Needs Git in this project. Without it they all change the same files; give them tasks in different parts of the project.'}
              </small>
            </span>
          </label>
        </div>
        )}
        {compare && git && <GitStart git={git} cwd={cwd.trim()} why="Comparing needs Git in this project, so each one gets its own copy." onDone={(st) => { setGit(st); setError(''); }} />}
        <label className="field">
          <span>Team name</span>
          <input value={name} onChange={(e) => setName(e.target.value)} maxLength={40} placeholder={managed ? 'E.g. Shop payments. The instances are named after it.' : `Optional. E.g. "${folderName(cwd || 'Login')}" names them ${folderName(cwd || 'Login')} 1, ${folderName(cwd || 'Login')} 2…; empty names each one after its task`} />
        </label>
        {error && <p className="form-error">{error}</p>}
        <div className="form-actions">
          <span className="hint">
            {managed ? 'Starts the manager only' : ready.length === 0 ? 'Write at least one task' : `${ready.length} ${ready.length === 1 ? 'instance' : 'instances'}: ${ready.map((m) => AGENT_LABEL[m.agent]).join(', ')}`}
          </span>
          <button type="button" className="btn ghost" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="btn primary" disabled={!cwd.trim() || (managed ? !name.trim() : !ready.length) || busy}>
            {busy ? 'Starting…' : managed ? 'Start the manager' : `Start ${ready.length || ''} side by side`.replace('  ', ' ')}
          </button>
        </div>
      </form>
    </Modal>
  );
}

/**
 * Turns Git on for a team's project, or makes its first commit, right in the dialog. Asks whether the first commit
 * takes the files the folder has now or nothing.
 */
function GitStart({ git, cwd, why, onDone }: { git: GitState; cwd: string; why: string; onDone: (st: GitState) => void }) {
  const [first, setFirst] = useState<'all' | 'empty'>('all');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  useEffect(() => setErr(''), [cwd]);
  const noRepo = !git.isRepo;
  if (!git.available || git.notProject || (!noRepo && git.commits.length)) {
    if (git.notProject) return <div className="warn">{why} This is {git.notProject}, not a project folder; pick a project.</div>;
    if (!git.available) return <div className="warn">{why} {git.error ?? 'Git is not installed on this computer.'}</div>;
    return null;
  }
  const go = async () => {
    setBusy(true);
    setErr('');
    try {
      onDone(await hub.gitInit(cwd, first));
    } catch (e) {
      setErr(errorText(e));
    }
    setBusy(false);
  };
  return (
    <div className="warn git-start">
      <div>{noRepo ? `${why} This project does not have Git yet.` : `${why} This project has Git, but no commit yet to branch from.`}</div>
      <div className="sig-modes">
        <label className={first === 'all' ? 'on' : ''}>
          <input type="radio" checked={first === 'all'} onChange={() => setFirst('all')} />
          <span>
            <b>Commit what is in the folder now</b>
            <small>The files the project has now go into the first commit, so the team starts from them. What .gitignore leaves out (node_modules, .env and the like) stays out.</small>
          </span>
        </label>
        <label className={first === 'empty' ? 'on' : ''}>
          <input type="radio" checked={first === 'empty'} onChange={() => setFirst('empty')} />
          <span>
            <b>Start empty</b>
            <small>The first commit has nothing in it. The files stay in the folder as they are, outside Git, and the team starts from an empty project.</small>
          </span>
        </label>
      </div>
      <div className="git-start-row">
        <button type="button" className="btn small primary" disabled={busy || !cwd} onClick={() => void go()}>
          {busy ? 'Turning on…' : noRepo ? 'Turn on Git' : 'Make the first commit'}
        </button>
        {err && <span className="form-error">{err}</span>}
      </div>
    </div>
  );
}
