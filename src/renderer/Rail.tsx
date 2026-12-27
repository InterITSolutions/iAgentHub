import { useEffect, useMemo, useState, type MouseEvent as ReactMouseEvent, type ReactNode } from 'react';
import type { GroupInfo, HubSession, ProjectInfo, Team } from '../shared/types';
import { AgentBadge } from './Agents';
import { hub, isMac } from './api';
import { displayName, folderName, statusLine, timeAgo } from './util';

export type SideView = 'instances' | 'groups' | 'teams' | 'projects';
export const SIDE_VIEWS: SideView[] = ['instances', 'groups', 'teams', 'projects'];
const MOD = isMac ? '⌘' : 'Ctrl';

const I = {
  instances: (
    <path d="M3 4.5h12M3 9h12M3 13.5h8" />
  ),
  groups: (
    <>
      <path d="M2.5 5.5V14a1 1 0 0 0 1 1h11a1 1 0 0 0 1-1V7a1 1 0 0 0-1-1H9L7.5 4h-4a1 1 0 0 0-1 1.5z" />
      <path d="M6 10.5h6" />
    </>
  ),
  teams: (
    <>
      <circle cx="9" cy="5.2" r="2.2" />
      <path d="M5 14.5c0-2.3 1.8-4 4-4s4 1.7 4 4" />
      <circle cx="3.8" cy="8" r="1.5" />
      <circle cx="14.2" cy="8" r="1.5" />
      <path d="M1.5 14c0-1.5.9-2.6 2.3-2.6M16.5 14c0-1.5-.9-2.6-2.3-2.6" />
    </>
  ),
  projects: (
    <>
      <path d="M2.5 5a1 1 0 0 1 1-1h3.8l1.5 1.8h5.7a1 1 0 0 1 1 1V13a1 1 0 0 1-1 1h-11a1 1 0 0 1-1-1z" />
    </>
  ),
  history: (
    <>
      <path d="M3.2 9a5.8 5.8 0 1 0 1.7-4.1" />
      <path d="M2.8 2.8v2.6h2.6" />
      <path d="M9 5.8V9l2.2 1.4" />
    </>
  ),
  today: (
    <>
      <rect x="2.5" y="3.5" width="13" height="12" rx="1.5" />
      <path d="M2.5 7.5h13M6 2v3M12 2v3" />
      <path d="M6 11h2" />
    </>
  ),
  board: (
    <>
      <rect x="2.5" y="3" width="3.6" height="12" rx="1" />
      <rect x="7.2" y="3" width="3.6" height="8" rx="1" />
      <rect x="11.9" y="3" width="3.6" height="10" rx="1" />
    </>
  ),
  workflows: (
    <>
      <rect x="2" y="2.5" width="5" height="4" rx="1" />
      <rect x="11" y="7" width="5" height="4" rx="1" />
      <rect x="2" y="11.5" width="5" height="4" rx="1" />
      <path d="M7 4.5h2a1.5 1.5 0 0 1 1.5 1.5v1M7 13.5h2a1.5 1.5 0 0 0 1.5-1.5v-1" />
    </>
  ),
  overview: (
    <>
      <circle cx="9" cy="9" r="6" />
      <circle cx="9" cy="9" r="2" />
    </>
  ),
  settings: (
    <path d="M9 6.4a2.6 2.6 0 1 0 0 5.2 2.6 2.6 0 0 0 0-5.2zm5.6 3.4.1-.8-.1-.8 1.5-1.2-1.5-2.6-1.8.7a5 5 0 0 0-1.4-.8l-.3-1.9H8l-.3 1.9a5 5 0 0 0-1.4.8l-1.8-.7L3 6.8 4.5 8l-.1.8.1.8L3 10.8l1.5 2.6 1.8-.7c.4.3.9.6 1.4.8l.3 1.9h3.1l.3-1.9c.5-.2 1-.5 1.4-.8l1.8.7 1.5-2.6z" />
  ),
};

export function Icon({ name }: { name: keyof typeof I }) {
  return (
    <svg width="18" height="18" viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {I[name]}
    </svg>
  );
}

/** An icon with its name under it, so nobody has to hover to learn what it is; the tip adds the shortcut. */
function RailBtn({ icon, text, label, on, badge, warn, onClick }: { icon: keyof typeof I; text: string; label: string; on?: boolean; badge?: number; warn?: boolean; onClick: () => void }) {
  return (
    <button className={`rail-btn ${on ? 'on' : ''}`} onClick={onClick} aria-label={label} aria-pressed={on} data-tip={label}>
      <Icon name={icon} />
      <span className="rail-text" aria-hidden="true">{text}</span>
      {!!badge && <span className={`rail-badge ${warn ? 'warn' : ''}`}>{badge > 9 ? '9+' : badge}</span>}
    </button>
  );
}

/** The narrow bar on the far left: what the list next to it shows, and the windows that open over everything. */
export function Rail({
  view,
  onView,
  needsYou,
  plans,
  onHistory,
  onToday,
  onBoard,
  onOverview,
  onWorkflows,
  onSettings,
}: {
  view: SideView;
  onView: (v: SideView) => void;
  needsYou: number;
  plans: number;
  onHistory: () => void;
  onToday: () => void;
  onBoard: () => void;
  onOverview: () => void;
  onWorkflows: () => void;
  onSettings: () => void;
}) {
  return (
    <nav className="rail" aria-label="Sections">
      <RailBtn icon="instances" text="Chats" label={`Instances (${MOD}+Shift+1)`} on={view === 'instances'} badge={needsYou} warn onClick={() => onView('instances')} />
      <RailBtn icon="groups" text="Groups" label={`Groups (${MOD}+Shift+2)`} on={view === 'groups'} onClick={() => onView('groups')} />
      <RailBtn icon="teams" text="Teams" label={`Teams (${MOD}+Shift+3)`} on={view === 'teams'} badge={plans} warn onClick={() => onView('teams')} />
      <RailBtn icon="projects" text="Projects" label={`Projects (${MOD}+Shift+4)`} on={view === 'projects'} onClick={() => onView('projects')} />
      <div className="rail-sep" />
      <RailBtn icon="overview" text="Overview" label={`Overview: every chat on one map (${MOD}+Shift+O)`} onClick={onOverview} />
      <RailBtn icon="workflows" text="Workflows" label="Workflows and scheduled tasks" onClick={onWorkflows} />
      <RailBtn icon="board" text="Board" label="Board: all instances by what they are doing" onClick={onBoard} />
      <RailBtn icon="today" text="Today" label="Today: what was done, by project, and statistics" onClick={onToday} />
      <RailBtn icon="history" text="History" label={`Past conversations (${MOD}+Shift+H)`} onClick={onHistory} />
      <div className="rail-fill" />
      <RailBtn icon="settings" text="Settings" label={`Settings (${MOD}+,)`} onClick={onSettings} />
    </nav>
  );
}

function SideHead({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="pane-head">
      <h2>{title}</h2>
      {children}
    </div>
  );
}

const plus = (
  <svg width="11" height="11" viewBox="0 0 12 12" aria-hidden="true">
    <path d="M6 1.5v9M1.5 6h9" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
  </svg>
);

function Counts({ items }: { items: HubSession[] }) {
  const working = items.filter((s) => s.status === 'working').length;
  const waiting = items.filter((s) => s.status === 'waiting' || s.status === 'error').length;
  const open = items.filter((s) => s.managed && s.alive).length;
  return (
    <span className="side-counts">
      {waiting > 0 && <span className="sc waiting">{waiting} needs you</span>}
      {working > 0 && <span className="sc working">{working} working</span>}
      <span className="sc">{open ? `${open} open` : 'all closed'}</span>
      <span className="sc">{items.length} in all</span>
    </span>
  );
}

/** Each group the user made, with what its instances are doing. */
export function GroupsPanel({
  groups,
  info,
  onShow,
  onTools,
  onNotes,
  onMessage,
  onOpenAll,
}: {
  groups: { name: string; items: HubSession[] }[];
  info: Record<string, GroupInfo>;
  onShow: (name: string) => void;
  onTools: (name: string, x: number, y: number) => void;
  onNotes: (name: string) => void;
  onMessage: (name: string) => void;
  onOpenAll: (name: string) => void;
}) {
  return (
    <div className="side-panel">
      <SideHead title="Groups" />
      <div className="side-scroll">
        {groups.length === 0 && <p className="sidebar-empty">No groups yet. In Instances, right-click an instance and make a group, for example one per client or per project.</p>}
        {groups.map((g) => {
          const gi = info[g.name];
          const todo = gi?.tasks.filter((t) => !t.done) ?? [];
          const closed = g.items.filter((s) => s.managed && !s.alive).length;
          return (
            <div
              key={g.name}
              className={`side-card ${gi?.colour ? `gc-${gi.colour} coloured` : ''}`}
              onContextMenu={(e) => {
                e.preventDefault();
                onTools(g.name, e.clientX, e.clientY);
              }}
            >
              <button className="side-card-main" onClick={() => onShow(g.name)} title="Show its instances">
                <span className="side-card-title">
                  {gi?.colour ? <span className={`group-mark gc-${gi.colour}`} /> : null}
                  <span className="truncate">{g.name}</span>
                </span>
                <Counts items={g.items} />
                {todo.length > 0 && (
                  <span className="side-card-line">
                    {todo.length} to do: {todo[0].text}
                    {todo.length > 1 ? ' …' : ''}
                  </span>
                )}
                {gi?.notes?.trim() && <span className="side-card-line muted">{gi.notes.trim().split('\n')[0]}</span>}
              </button>
              <div className="side-card-actions">
                <button className="btn small ghost" onClick={() => onNotes(g.name)}>
                  Notes
                </button>
                <button className="btn small ghost" onClick={() => onMessage(g.name)}>
                  Message all
                </button>
                {closed > 0 && (
                  <button className="btn small ghost" onClick={() => onOpenAll(g.name)} title="Continues every closed instance of the group">
                    Open all
                  </button>
                )}
                <button
                  className="btn small ghost"
                  aria-label="More"
                  title="More (also with a right-click)"
                  onClick={(e) => {
                    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
                    onTools(g.name, r.left, r.bottom + 4);
                  }}
                >
                  ⋯
                </button>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

/** Teams: a manager and its workers, as one piece of work. */
export function TeamsPanel({
  teams,
  sessions,
  selectedId,
  onSelect,
  onPlan,
  onNew,
  onStartManager,
  onWrap,
  onDelete,
}: {
  teams: Team[];
  sessions: HubSession[];
  selectedId: string | null;
  onSelect: (id: string) => void;
  onPlan: (teamId: string) => void;
  onNew: () => void;
  onStartManager: (teamId: string) => void;
  onWrap: (teamId: string) => void;
  onDelete: (teamId: string, close: boolean) => void;
}) {
  const [asking, setAsking] = useState<string | null>(null);
  return (
    <div className="side-panel">
      <SideHead title="Teams">
        <button className="btn small" onClick={onNew} title={`A manager that plans the work and workers that do it, or several instances side by side (${MOD}+Shift+T)`}>
          {plus} New team
        </button>
      </SideHead>
      <div className="side-scroll">
        {teams.length === 0 && (
          <p className="sidebar-empty">No teams yet. A team has a manager that plans the work, workers that do it side by side, and a review at the end.</p>
        )}
        {[...teams]
          .sort((a, b) => b.createdAt - a.createdAt)
          .map((t) => {
            const manager = sessions.find((s) => s.id === t.managerId);
            const workers = sessions.filter((s) => s.team?.id === t.id && s.team.role === 'worker');
            const members = [manager, ...workers].filter((s): s is HubSession => !!s);
            return (
              <div key={t.id} className={`side-card ${members.some((s) => s.id === selectedId) ? 'current' : ''}`}>
                <button className="side-card-main" onClick={() => manager && onSelect(manager.id)} disabled={!manager} title={manager ? 'Go to the manager' : undefined}>
                  <span className="side-card-title">
                    <span className="truncate">{t.name}</span>
                    {t.wrap ? <span className={`badge ${t.wrap.step === 'done' ? 'ok' : 'warn'}`}>{t.wrap.step === 'done' ? 'On Git' : 'Wrapping up'}</span> : t.ready ? <span className="badge ok">Done</span> : t.plan ? <span className="badge warn">Plan waiting</span> : null}
                  </span>
                  <span className="side-card-line muted">
                    {folderName(t.cwd)} · {timeAgo(t.createdAt)}
                  </span>
                  <Counts items={members} />
                </button>
                {members.length > 0 && (
                  <div className="side-members">
                    {members.map((s) => (
                      <button key={s.id} className={`side-member s-${s.status} ${s.id === selectedId ? 'on' : ''}`} onClick={() => onSelect(s.id)} title={statusLine(s)}>
                        <span className="signal" aria-hidden="true" />
                        <AgentBadge agent={s.agent} compact />
                        <span className="truncate">{s.id === t.managerId && !/manager/i.test(displayName(s)) ? `Manager · ${displayName(s)}` : displayName(s)}</span>
                      </button>
                    ))}
                  </div>
                )}
                {asking === t.id ? (
                  <div className="side-card-confirm">
                    <span>
                      Delete the team {t.name}?{' '}
                      {members.length > 0 ? `Its ${members.length === 1 ? 'instance' : `${members.length} instances`} can close with it. ` : ''}
                      The work stays on its Git branches.
                    </span>
                    <div className="side-card-actions">
                      {members.length > 0 && (
                        <button className="btn small danger" onClick={() => (setAsking(null), onDelete(t.id, true))}>
                          Delete and close {members.length === 1 ? 'its instance' : 'its instances'}
                        </button>
                      )}
                      <button className="btn small" onClick={() => (setAsking(null), onDelete(t.id, false))}>
                        {members.length > 0 ? 'Only the team' : 'Delete'}
                      </button>
                      <button className="btn small ghost" onClick={() => setAsking(null)}>
                        Cancel
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="side-card-actions">
                    {t.plan && (
                      <button className="btn small primary" onClick={() => onPlan(t.id)}>
                        Look at the plan
                      </button>
                    )}
                    {manager && (!manager.alive || manager.status === 'ended' || manager.status === 'error') && (
                      <button className="btn small" onClick={() => onStartManager(t.id)} title="Starts the manager's agent again, in its working copy">
                        Start the manager again
                      </button>
                    )}
                    {!t.wrap && manager && workers.length > 0 && (
                      <button className="btn small" onClick={() => onWrap(t.id)} title="The workers hand over, the manager merges and pushes everything once">
                        Wrap up and push…
                      </button>
                    )}
                    <button className="btn small ghost" onClick={() => setAsking(t.id)}>
                      Delete team
                    </button>
                  </div>
                )}
              </div>
            );
          })}
      </div>
    </div>
  );
}

const same = (a: string, b: string) => a.replace(/[\\/]+$/, '').toLowerCase() === b.replace(/[\\/]+$/, '').toLowerCase();

/** Project folders as a tree: open a folder to see its instances; a new instance or the folder on hover. */
export function ProjectsPanel({ sessions, selectedId, onSelect, onNew }: { sessions: HubSession[]; selectedId: string | null; onSelect: (id: string) => void; onNew: (cwd: string) => void }) {
  const [projects, setProjects] = useState<ProjectInfo[] | null>(null);
  const [filter, setFilter] = useState('');
  // Folded open by the user; folders with something running start open.
  const [openSet, setOpenSet] = useState<Set<string>>(() => new Set(JSON.parse(localStorage.getItem('iagenthub.projectsOpen') ?? '[]') as string[]));
  const [closedSet, setClosedSet] = useState<Set<string>>(() => new Set(JSON.parse(localStorage.getItem('iagenthub.projectsClosed') ?? '[]') as string[]));
  useEffect(() => {
    void hub.projects().then(setProjects).catch(() => setProjects([]));
  }, []);
  const list = useMemo(() => {
    const f = filter.trim().toLowerCase();
    const inProject = (p: ProjectInfo) => sessions.filter((s) => s.managed && (same(s.cwd, p.path) || (s.worktreePath ? same(s.worktreePath, p.path) : false)));
    return (projects ?? [])
      .filter((p) => !f || `${p.name} ${p.path}`.toLowerCase().includes(f))
      .map((p) => ({ p, items: inProject(p).sort((a, b) => Number(b.alive) - Number(a.alive) || b.updatedAt - a.updatedAt) }))
      .sort((a, b) => Number(b.items.some((s) => s.alive)) - Number(a.items.some((s) => s.alive)) || b.p.mtime - a.p.mtime);
  }, [projects, sessions, filter]);
  const running = list.filter((x) => x.items.some((s) => s.alive));
  const rest = list.filter((x) => !x.items.some((s) => s.alive));
  const isOpen = (path: string, live: boolean) => (live ? !closedSet.has(path) : openSet.has(path));
  const toggle = (path: string, live: boolean) => {
    const flip = (set: Set<string>, store: string, upd: (x: Set<string>) => void) => {
      const n = new Set(set);
      if (n.has(path)) n.delete(path);
      else n.add(path);
      localStorage.setItem(store, JSON.stringify([...n].slice(-300)));
      upd(n);
    };
    if (live) flip(closedSet, 'iagenthub.projectsClosed', setClosedSet);
    else flip(openSet, 'iagenthub.projectsOpen', setOpenSet);
  };

  const row = ({ p, items }: { p: ProjectInfo; items: HubSession[] }) => {
    const live = items.some((s) => s.alive);
    const open = isOpen(p.path, live);
    const waiting = items.some((s) => s.status === 'waiting' || s.status === 'error');
    const working = items.some((s) => s.status === 'working');
    const shown = items.filter((s) => s.alive).concat(items.filter((s) => !s.alive).slice(0, 3));
    return (
      <div key={p.path} className={`tree-node ${open ? 'open' : ''}`}>
        <div className={`tree-row ${items.some((s) => s.id === selectedId) ? 'current' : ''}`} title={p.path}>
          <button className="tree-main" onClick={() => toggle(p.path, live)} aria-expanded={open}>
            <svg className="tree-chev" width="9" height="9" viewBox="0 0 10 10" aria-hidden="true">
              <path d="M3 1.5L6.5 5 3 8.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
            <svg className="tree-folder" width="15" height="15" viewBox="0 0 16 16" aria-hidden="true">
              {open ? (
                <path d="M1.8 4.3a1 1 0 0 1 1-1h3.4l1.3 1.5h5.2a1 1 0 0 1 1 1v1H4.2L2.3 12.5" fill="none" stroke="currentColor" strokeWidth="1.2" strokeLinejoin="round" />
              ) : null}
              <path
                d={open ? 'M4.2 6.8h10.6l-2 6H2.3z' : 'M1.8 4.3a1 1 0 0 1 1-1h3.4l1.3 1.5h5.7a1 1 0 0 1 1 1v6.4a1 1 0 0 1-1 1H2.8a1 1 0 0 1-1-1z'}
                fill="currentColor"
                fillOpacity="0.16"
                stroke="currentColor"
                strokeWidth="1.2"
                strokeLinejoin="round"
              />
            </svg>
            <span className="tree-name truncate">{p.name}</span>
            {waiting ? <span className="tree-dot waiting" title="Needs you" /> : working ? <span className="tree-dot working" title="Working" /> : null}
            {live && <span className="tree-count">{items.filter((s) => s.alive).length}</span>}
            {!live && <span className="tree-time">{timeAgo(p.mtime)}</span>}
          </button>
          <span className="tree-tools">
            <button className="icon-btn subtle" title={`New instance in ${p.name}`} aria-label={`New instance in ${p.name}`} onClick={() => onNew(p.path)}>
              {plus}
            </button>
            <button className="icon-btn subtle" title="Open the folder" aria-label="Open the folder" onClick={() => void hub.openFolder(p.path)}>
              <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
                <path d="M7 1.5h3.5V5M10.3 1.7 5.5 6.5M9.5 7.5v2a1 1 0 0 1-1 1h-6a1 1 0 0 1-1-1v-6a1 1 0 0 1 1-1h2" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </button>
          </span>
        </div>
        {open && (
          <div className="tree-children">
            {shown.map((s) => (
              <button key={s.id} className={`tree-leaf s-${s.status} ${s.alive ? '' : 'closed'} ${s.id === selectedId ? 'on' : ''}`} onClick={() => onSelect(s.id)} title={statusLine(s)}>
                <span className="signal" aria-hidden="true" />
                <AgentBadge agent={s.agent} compact />
                <span className="truncate">{displayName(s)}</span>
                {s.gitBranch && s.gitBranch !== 'HEAD' && <span className="tree-branch truncate">{s.gitBranch}</span>}
              </button>
            ))}
            {items.length > shown.length && <span className="tree-more">{items.length - shown.length} more closed: see Instances</span>}
            {items.length === 0 && (
              <button className="tree-leaf tree-new" onClick={() => onNew(p.path)}>
                {plus}
                <span>New instance here</span>
              </button>
            )}
            {p.git && <span className="tree-meta">Git repository</span>}
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="side-panel">
      <SideHead title="Projects">
        <span className="pane-count">{projects?.length ?? ''}</span>
      </SideHead>
      {(projects?.length ?? 0) > 6 && (
        <div className="side-search">
          <svg width="13" height="13" viewBox="0 0 16 16" aria-hidden="true">
            <circle cx="7" cy="7" r="4.8" fill="none" stroke="currentColor" strokeWidth="1.6" />
            <path d="M10.6 10.6L14 14" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
          </svg>
          <input value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Find a project" aria-label="Find a project" spellCheck={false} />
        </div>
      )}
      <div className="side-scroll tree">
        {projects === null && <p className="sidebar-empty">Reading projects…</p>}
        {projects?.length === 0 && <p className="sidebar-empty">No projects in your projects folder yet. Settings → Projects sets that folder.</p>}
        {running.length > 0 && <div className="tree-label">Running</div>}
        {running.map(row)}
        {rest.length > 0 && <div className="tree-label">{running.length ? 'Other projects' : 'All projects'}</div>}
        {rest.map(row)}
        {filter && list.length === 0 && <p className="sidebar-empty">No project matches.</p>}
      </div>
    </div>
  );
}

const SIDE_MIN = 220;
const SIDE_MAX = 640;
const SIDE_DEFAULT = 312;

function applySideWidth(w: number) {
  document.documentElement.style.setProperty('--sidebar-w', `${w}px`);
}

/** The width the user dragged the list to, from the last time. */
export function restoreSideWidth() {
  const w = Number(localStorage.getItem('iagenthub.sideWidth'));
  if (w >= SIDE_MIN && w <= SIDE_MAX) applySideWidth(w);
}

/** The line between the list and the terminal: drag it to make the list wider or narrower; double-click for the usual width. */
export function SideResizer() {
  const [drag, setDrag] = useState(false);
  const start = (e: ReactMouseEvent) => {
    e.preventDefault();
    const from = e.clientX;
    const was = parseInt(getComputedStyle(document.documentElement).getPropertyValue('--sidebar-w')) || SIDE_DEFAULT;
    let now = was;
    setDrag(true);
    const move = (ev: MouseEvent) => {
      now = Math.round(Math.min(SIDE_MAX, Math.max(SIDE_MIN, was + ev.clientX - from)));
      applySideWidth(now);
    };
    const up = () => {
      window.removeEventListener('mousemove', move);
      window.removeEventListener('mouseup', up);
      setDrag(false);
      localStorage.setItem('iagenthub.sideWidth', String(now));
      // Terminals fit themselves to the new width.
      window.dispatchEvent(new Event('resize'));
    };
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
  };
  const step = (by: number) => {
    const was = parseInt(getComputedStyle(document.documentElement).getPropertyValue('--sidebar-w')) || SIDE_DEFAULT;
    const w = Math.min(SIDE_MAX, Math.max(SIDE_MIN, was + by));
    applySideWidth(w);
    localStorage.setItem('iagenthub.sideWidth', String(w));
    window.dispatchEvent(new Event('resize'));
  };
  return (
    <div
      className={`side-resizer ${drag ? 'drag' : ''}`}
      role="separator"
      aria-orientation="vertical"
      aria-label="Width of the list"
      tabIndex={0}
      title="Drag to make the list wider or narrower. Double-click for the usual width."
      onMouseDown={start}
      onDoubleClick={() => {
        applySideWidth(SIDE_DEFAULT);
        localStorage.removeItem('iagenthub.sideWidth');
        window.dispatchEvent(new Event('resize'));
      }}
      onKeyDown={(e) => {
        if (e.key === 'ArrowLeft') step(-20);
        if (e.key === 'ArrowRight') step(20);
      }}
    >
      {drag && <div className="side-resizer-shield" />}
    </div>
  );
}
