import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { RemoteChatPane, RemoteRow, RemoteWraps } from './RemoteChat';
import type { DevicesState, RemoteChat, RemoteWrap, AgentKind, GroupInfo, HooksState, HubSession, Prefs, SavedPrompt, SharedChat, Team } from '../shared/types';
import { AGENT_KINDS, AGENT_LABEL, asAgent } from '../shared/agents';
import { AutoModal, TeamBar, TeamPlanModal, WrapUpModal } from './TeamPlan';
import { ShareAccountsBar } from './Devices';
import { SharedChatBar } from './SharedChat';
import { SubAgentsPanel, SubAgentStrip } from './SubAgents';
import { ChatChecker, CrossCheckBar, useCrossChecks } from './CrossCheck';
import { RoleBar } from './Roles';
import { llmModel, OwnLlmBar, useLlms } from './OwnLlm';
import { asPaste } from '../shared/paste';
import { errorText, hub, isMac } from './api';
import { GitModal } from './GitPanel';
import { AccessPrompt, useAccess } from './Access';
import { UsageMeter } from './Usage';
import { DictationControl, TermMic, useDictationState } from './Dictation';
import { playSound } from './sounds';
import { EditorPane, FilesPanel, joinPath } from './Files';
import { MediaPane, mediaKind } from './Media';
import { SetupModal } from './Setup';
import { DeleteConversationModal, HistoryModal, NewSessionModal, type DeleteTarget } from './Modals';
import { NewFromModal } from './NewFrom';
import { MoveProjectModal } from './MoveProject';
import { DeleteManyModal, PickBar, PickBox, type DeleteItem } from './Picks';
import { pickRow, shownPicks } from './pickRows';
import { SECTIONS, SettingsModal } from './Settings';
import { BoardModal } from './Board';
import { OverviewModal } from './Overview';
import { DailyModal } from './Daily';
import { AutomationModal, type AutomationTab } from './Automation';
import { GroupMessageModal, GroupNotesModal, GroupToolsMenu, NO_INFO } from './GroupTools';
import { Palette, type Command } from './Palette';
import { CodexUpdateBanner, MissedTasksBar, PromptMenu, UpdateBanner } from './Extras';
import { clock, QueueMenu } from './Queue';
import { ReviewModal } from './Review';
import { ChatPlaceDialog, continueHere, placeFirst } from './ChatPlace';
import { TakeOverPick, type TakeOverPickData } from './TakeOverPick';
import { TakeOverReport, type TakeOverFailure, type TakeOverReportData } from './TakeOverReport';
import { focusTerminalSoon, TerminalPane } from './TerminalPane';
import { ConfirmButton, MenuButton } from './ui';
import { AgentBadge } from './Agents';
import { CellHead, GridBar, gridBoxes, MAX_PANES, TeamModal, ViewMenu, type GridMode } from './Grid';
import { GroupsPanel, Icon, ProjectsPanel, Rail, restoreSideWidth, SIDE_VIEWS, SideResizer, TeamsPanel, type SideView } from './Rail';

restoreSideWidth();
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

/**
 * Chats that another chat opened come right after it, oldest first, so they show under it. One whose opener is not in
 * the same list keeps its place.
 */
function nestOpened(items: HubSession[]): HubSession[] {
  const ids = new Set(items.map((s) => s.id));
  const under = (s: HubSession) => !!s.openedBy && s.openedBy.id !== s.id && ids.has(s.openedBy.id);
  const kids = new Map<string, HubSession[]>();
  for (const s of items) if (under(s)) (kids.get(s.openedBy!.id) ?? kids.set(s.openedBy!.id, []).get(s.openedBy!.id)!).push(s);
  const out: HubSession[] = [];
  const seen = new Set<string>();
  const put = (s: HubSession) => {
    if (seen.has(s.id)) return;
    seen.add(s.id);
    out.push(s);
    for (const k of kids.get(s.id) ?? []) put(k);
  };
  for (const s of items) if (!under(s)) put(s);
  for (const s of items) put(s);
  return out;
}

type ProjectPart = { key: string; name: string; cwd: string; items: HubSession[] };
/** Chats by their project, in the order the projects come. A chat another one opened stays with that one. */
function byProject(items: HubSession[], root?: string): ProjectPart[] {
  const byId = new Map(items.map((s) => [s.id, s]));
  const parts = new Map<string, ProjectPart>();
  for (const s of items) {
    const cwd = (s.openedBy && byId.get(s.openedBy.id)?.cwd) || s.cwd;
    const p = projectOf(cwd, root);
    if (!parts.has(p.key)) parts.set(p.key, { ...p, cwd, items: [] });
    parts.get(p.key)!.items.push(s);
  }
  return [...parts.values()].map((g) => ({ ...g, items: nestOpened(g.items) }));
}

/** The name of a project above its chats, with a + for a new one there. */
function ProjectLabel({ p, group, onNew }: { p: ProjectPart; group?: string; onNew: () => void }) {
  const what = `New instance in ${p.name}${group ? `, in the group ${group}` : ''}`;
  return (
    <div className="project-label" title={p.cwd}>
      <span className="truncate">{p.name}</span>
      <button className="icon-btn subtle" title={what} aria-label={what} onClick={onNew}>
        <svg width="10" height="10" viewBox="0 0 12 12"><path d="M6 1.5v9M1.5 6h9" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" /></svg>
      </button>
    </div>
  );
}

/** How a row stands to the chats around it: under the chat that opened it, or the opener of some. */
type RowNest = { nested: boolean; depth: number; from?: string; opened: number };
function nestInfo(s: HubSession, list: HubSession[], all: HubSession[]): RowNest {
  const nested = !!s.openedBy && list.some((x) => x.id === s.openedBy!.id);
  // How deep: a chat opened from one that was itself opened from another is set in once more (at most 4 times).
  let depth = 0;
  for (let p: HubSession | undefined = s, seen = new Set<string>(); p?.openedBy && depth < 4 && !seen.has(p.id); depth++) {
    seen.add(p.id);
    p = list.find((x) => x.id === p!.openedBy!.id);
    if (!p) break;
  }
  const opener = s.openedBy && !nested ? all.find((x) => x.id === s.openedBy!.id) : undefined;
  return { nested, depth, from: opener ? displayName(opener) : undefined, opened: all.filter((x) => x.openedBy?.id === s.id && x.alive).length };
}

function SessionRow({
  s,
  selected,
  side,
  index,
  onClick,
  onMenu,
  snippet,
  nest,
  onNewFrom,
  picks,
  onPick,
}: {
  s: HubSession;
  selected: boolean;
  side?: boolean;
  index?: number;
  onClick: () => void;
  onMenu?: (s: HubSession, x: number, y: number) => void;
  /** Where the search words were found in the conversation. */
  snippet?: string;
  nest?: RowNest;
  /** New chat from here, from the + on the row. */
  onNewFrom?: (s: HubSession) => void;
  /** The selected chats while several are being selected, else null. */
  picks?: ReadonlySet<string> | null;
  onPick?: (s: HubSession, shift: boolean) => void;
}) {
  const picked = !!picks?.has(s.id);
  const branch = s.gitBranch && s.gitBranch !== 'HEAD' ? s.gitBranch : '';
  const row = (
    <button
      title={s.openedBy ? (s.openedBy.byUser ? `Opened by you from "${s.openedBy.name}"` : `Opened by another chat as "${s.openedBy.name}"`) : undefined}
      className={`row s-${s.status} ${selected ? 'selected' : ''} ${(s.unread && !selected) || s.markedUnread ? 'unread' : ''} ${s.todo ? 'todo' : ''} ${side ? 'side' : ''} ${s.managed && s.alive && s.status === 'ended' ? 'shell-only' : ''} ${picked ? 'picked' : ''}`}
      aria-pressed={picks && onPick ? picked : undefined}
      onClick={(e) => {
        // Ctrl or Shift with a click starts selecting; from then on every click selects.
        if (onPick && s.managed && (picks || e.ctrlKey || e.metaKey || e.shiftKey)) onPick(s, e.shiftKey);
        else onClick();
      }}
      onContextMenu={
        onMenu && s.managed
          ? (e) => {
              e.preventDefault();
              onMenu(s, e.clientX, e.clientY);
            }
          : undefined
      }
    >
      <span className="signal" aria-hidden="true" />
      <span className="row-body">
        <span className="row-top">
          {picks && onPick && <PickBox on={picked} />}
          <AgentBadge agent={s.agent} compact />
          <span className="row-title">{displayName(s)}</span>
          {s.todo && <span className="todo-mark" title="To do: you marked that something is still to be done here. Right-click to take the mark off.">To do</span>}
          {((s.unread && !selected) || s.markedUnread) && <span className="unread-dot" title={s.markedUnread ? 'Marked as unread by you' : 'New: it answered while you were in another chat'} aria-label="New answer" />}
          <span className="row-time">{timeAgo(s.statusSince)}</span>
        </span>
        <span className="row-folder">
          <span className="truncate">{folderName(s.worktreePath || s.cwd)}</span>
          {branch && <span className="branch">{branch}</span>}
          {s.startedFrom && (
            <span className="from-device" title={`${s.startedFrom} started this chat here. It runs on this computer; its answers go back to ${s.startedFrom}.`}>
              from {s.startedFrom}
            </span>
          )}
          {nest?.from && <span className="opened-from">from {nest.from}</span>}
          {!!nest?.opened && <span className="opened-count" title="Chats it opened, shown under it">{nest.opened} opened</span>}
          {index !== undefined && index < 9 && <kbd>{MOD}{index + 1}</kbd>}
        </span>
        <span className="row-status">{statusLine(s)}</span>
        {snippet && <span className="row-snippet">{snippet}</span>}
      </span>
    </button>
  );
  const withPlus =
    onNewFrom && s.managed && !picks ? (
      <div className="row-wrap">
        {row}
        <button
          className="row-plus"
          title="New chat from here: same folder, shown under this one, and it knows what was said here"
          aria-label={`New chat from ${displayName(s)}`}
          onClick={(e) => {
            e.stopPropagation();
            onNewFrom(s);
          }}
        >
          <svg width="10" height="10" viewBox="0 0 12 12"><path d="M6 1.5v9M1.5 6h9" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" /></svg>
        </button>
      </div>
    ) : (
      row
    );
  let out = s.subagents?.length ? (
    <div className="row-with-subs">
      {withPlus}
      <SubAgentStrip s={s} selected={selected} onOpen={onClick} />
    </div>
  ) : (
    withPlus
  );
  for (let i = 0; i < (nest?.nested ? Math.max(1, nest.depth) : 0); i++) out = <div className="nest">{out}</div>;
  return out;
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

/** A group the user made: folds open and closed, and its name can be changed. */
function UserGroup({
  name,
  items,
  collapsed,
  onToggle,
  onRename,
  info,
  onTools,
  children,
}: {
  name: string;
  items: HubSession[];
  info: GroupInfo;
  onTools: (x: number, y: number) => void;
  collapsed: boolean;
  onToggle: () => void;
  onRename: (to: string) => void;
  children: React.ReactNode;
}) {
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(name);
  const needs = items.some((s) => s.status === 'waiting' || s.status === 'error');
  const working = items.filter((s) => s.status === 'working').length;
  const open = items.filter((s) => s.managed && s.alive).length;
  const save = () => {
    setEditing(false);
    const v = value.trim();
    if (v && v !== name) onRename(v);
  };
  return (
    <section className={`group user-group ${collapsed ? 'folded' : ''}`}>
      <h3
        onContextMenu={(e) => {
          e.preventDefault();
          onTools(e.clientX, e.clientY);
        }}
      >
        {editing ? (
          <input
            className="group-name-input"
            autoFocus
            value={value}
            maxLength={80}
            onChange={(e) => setValue(e.target.value)}
            onBlur={save}
            onKeyDown={(e) => {
              if (e.key === 'Enter') save();
              if (e.key === 'Escape') {
                e.stopPropagation();
                setEditing(false);
              }
            }}
          />
        ) : (
          <button
            className="group-toggle"
            onClick={onToggle}
            onDoubleClick={() => {
              setValue(name);
              setEditing(true);
            }}
            aria-expanded={!collapsed}
            title="Click to fold or unfold, double-click to rename, right-click for more"
          >
            <svg className="chev" width="9" height="9" viewBox="0 0 10 10" aria-hidden="true">
              <path d="M3 1.5L6.5 5 3 8.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
            {info.colour && <span className={`group-mark gc-${info.colour}`} />}
            <span className="truncate">{name}</span>
            <span className="group-count">{items.length}</span>
            {info.tasks.some((t) => !t.done) && <span className="group-tasks">{info.tasks.filter((t) => !t.done).length} to do</span>}
            {collapsed && needs && <span className="group-flag waiting" title="An instance here needs you" />}
            {collapsed && !needs && working > 0 && <span className="group-flag working" title={`${working} working`} />}
            {collapsed && open > 0 && <span className="group-open">{open} open</span>}
          </button>
        )}
      </h3>
      {!collapsed && children}
    </section>
  );
}

/** Right-click menu of an instance: close it, remove it, delete it, or put it in a group. */
function GroupMenu({
  s,
  x,
  y,
  groups,
  onPick,
  onClose,
  onStop,
  onRemove,
  onDelete,
  onNewFrom,
  onMove,
  onMark,
  onSelect,
  onCheckError,
}: {
  s: HubSession;
  /** Set when the chat's work can be checked: errors of that choice go there. */
  onCheckError?: (m: string) => void;
  x: number;
  y: number;
  groups: string[];
  onNewFrom?: () => void;
  /** Move to a project: not for a team, Cross-check or read-only chat, or one another chat opened. */
  onMove?: () => void;
  onMark: (mark: { unread?: boolean; todo?: boolean }) => void;
  /** Starts selecting several chats, with this one. */
  onSelect: () => void;
  onPick: (group: string) => void;
  onClose: () => void;
  onStop: () => void;
  onRemove: () => void;
  onDelete?: () => void;
}) {
  const [name, setName] = useState('');
  // A working instance needs a second click to close.
  const [sure, setSure] = useState<'' | 'stop' | 'remove'>('');
  const working = s.alive && s.status === 'working';
  const twice = (what: 'stop' | 'remove', go: () => void) => () => {
    if (working && sure !== what) setSure(what);
    else go();
  };
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const down = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose();
    };
    const key = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('mousedown', down);
    window.addEventListener('keydown', key);
    return () => {
      window.removeEventListener('mousedown', down);
      window.removeEventListener('keydown', key);
    };
  }, [onClose]);
  const others = groups.filter((g) => g !== s.group);
  const create = () => {
    const v = name.trim();
    if (v) onPick(v);
  };
  return (
    <div ref={ref} className="group-menu" style={{ left: Math.min(x, window.innerWidth - 250), top: Math.max(8, Math.min(y, window.innerHeight - 90 - (others.length + 12) * 32)) }} role="menu">
      <div className="group-menu-title truncate">{displayName(s)}</div>
      {onNewFrom && (
        <button className="group-menu-item" role="menuitem" onClick={onNewFrom} title="A new chat in the same folder, shown under this one, that knows what was said here">
          New chat from here…
        </button>
      )}
      <button className="group-menu-item" role="menuitem" onClick={() => onMark({ unread: !(s.unread || s.markedUnread) })} title="Like an email: it shows as new in the list until you open it again">
        {s.unread || s.markedUnread ? 'Mark as read' : 'Mark as unread'}
      </button>
      <button className="group-menu-item" role="menuitem" onClick={() => onMark({ todo: !s.todo })} title="A mark that something is still to be done here. It stays until you take it off.">
        {s.todo ? 'Done: take the To do mark off' : 'Mark To do'}
      </button>
      <button className="group-menu-item" role="menuitem" onClick={onSelect} title={`Select several chats to close, remove or delete them together. Also with ${MOD}+click or Shift+click.`}>
        Select chats…
      </button>
      {onCheckError && <ChatChecker id={s.id} onError={onCheckError} />}
      {onMove && (
        <button className="group-menu-item" role="menuitem" onClick={onMove} disabled={working} title={working ? 'Wait until it is done' : 'A new chat goes on in a project with what was said'}>
          Move to a project…
        </button>
      )}
      {s.alive && (
        <button className={`group-menu-item ${sure === 'stop' ? 'danger' : ''}`} role="menuitem" onClick={twice('stop', onStop)} title="Ends the agent. The conversation stays saved and can be continued.">
          {sure === 'stop' ? 'It’s working! Close anyway?' : 'Close'}
        </button>
      )}
      <button
        className={`group-menu-item ${sure === 'remove' ? 'danger' : ''}`}
        role="menuitem"
        onClick={twice('remove', onRemove)}
        title="Takes it off this list. Nothing is deleted: the conversation stays saved and can be continued from Past conversations."
      >
        {sure === 'remove' ? 'It’s working! Close and remove?' : s.alive ? 'Close and remove from list' : 'Remove from list'}
      </button>
      {onDelete && (
        <button className="group-menu-item danger" role="menuitem" onClick={onDelete}>
          Delete for good…
        </button>
      )}
      {others.length > 0 && <div className="group-menu-sep" />}
      {others.map((g) => (
        <button key={g} className="group-menu-item" role="menuitem" onClick={() => onPick(g)}>
          {s.group ? 'Move to ' : 'Add to '}
          <b className="truncate">{g}</b>
        </button>
      ))}
      <div className="group-menu-new">
        <input
          autoFocus
          placeholder="New group name"
          value={name}
          maxLength={80}
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && create()}
        />
        <button className="btn small primary" disabled={!name.trim()} onClick={create}>
          Make group
        </button>
      </div>
      {s.group && (
        <button className="group-menu-item" role="menuitem" onClick={() => onPick('')}>
          Take out of {s.group}
        </button>
      )}
    </div>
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
  // Counted up to where the conversation is compacted, not to the model's whole window.
  const end = u.compactAt ?? u.contextMax;
  const pct = Math.min(100, Math.round((u.context / end) * 100));
  const level = pct >= 85 ? 'high' : pct >= 60 ? 'mid' : 'low';
  const n = (x: number) => x.toLocaleString('en-GB');
  const agent = AGENT_LABEL[asAgent(s.agent)];
  return (
    <span
      className={`ctx ${level}`}
      title={`Context in use: ${n(u.context)} tokens.\n${u.compactAt ? `${agent} compacts this conversation at about ${n(u.compactAt)}${u.compactGuess ? ' (its usual size; change it with /autocompact)' : ''}. The model itself takes ${n(u.contextMax)}.` : `The model takes ${n(u.contextMax)}.`}\nWritten by ${agent} in this conversation: ${n(u.totalOut)} tokens.${pct >= 85 ? `\nNearly there: ${agent} will make a summary and continue with that soon. Small details can be lost.` : ''}`}
    >
      <span className="ctx-bar">
        <i style={{ width: `${pct}%` }} />
      </span>
      {pct >= 90 ? 'Compacts soon' : 'Context'} {pct}%
      {u.model && <span className="ctx-model">{modelName(u.model)}</span>}
    </span>
  );
}

function SessionHeader({
  s,
  splitOptions,
  splitOn,
  splitFull,
  onSplit,
  onSplitAll,
  onUnsplit,
  onGit,
  onFiles,
  filesOn,
  onResume,
  onError,
  access,
  onAccess,
  onPrompt,
  onManagePrompts,
  others,
  onOtherAgent,
  onNewWindow,
}: {
  /** Moves this chat (or the side-by-side view with it) to a window of its own, e.g. on another screen. */
  onNewWindow?: () => void;
  /** Brings another agent (Claude, Codex or Gemini) into this conversation. */
  onOtherAgent?: (agent: AgentKind) => void;
  others: HubSession[];
  access?: { count: number; until: number };
  onAccess: () => void;
  onPrompt?: (p: SavedPrompt) => void;
  onManagePrompts: () => void;
  s: HubSession;
  splitOptions: HubSession[];
  splitOn: boolean;
  splitFull: boolean;
  onSplit: (id: string) => void;
  onSplitAll: () => void;
  onUnsplit: () => void;
  onGit: () => void;
  onFiles: () => void;
  filesOn: boolean;
  onResume: () => void;
  onError: (m: string) => void;
}) {
  const [menu, setMenu] = useState(false);
  const [handing, setHanding] = useState(false);
  const llms = useLlms();
  useEffect(() => setHanding(false), [s.id]);
  useEffect(() => {
    if (s.status === 'error' || s.status === 'ended') setHanding(false);
  }, [s.status]);
  const ctxPct = s.usage?.context ? s.usage.context / (s.usage.compactAt ?? s.usage.contextMax) : 0;
  const branch = s.gitBranch && s.gitBranch !== 'HEAD' ? s.gitBranch : '';
  const latest = s.lastAssistant || s.summary;
  const wrap = (p: Promise<unknown>) => p.catch((e) => onError(errorText(e)));
  const folder = s.worktreePath || s.cwd;
  return (
    <div className={`head s-${s.status}`}>
      <div className="head-top">
        <div className="head-id">
          <div className="title-row">
            <AgentBadge agent={s.agent} reason={s.autoReason} />
            <TitleEditor s={s} />
          </div>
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
          {s.limit && s.status === 'error' && (
            <span className="limit-chip" title={s.limit.until ? 'A usage limit stopped it.' : 'A usage limit stopped it. It is not known when that is over.'}>
              {s.limit.until ? `Limit over at ${clock(s.limit.until)}` : 'Usage limit'}
              {s.limit.until && !s.autoContinue && (
                <button className="link-btn" onClick={() => void wrap(hub.autoContinue(s.id, true))}>
                  Continue then
                </button>
              )}
              {s.limit.until && s.autoContinue && ', continues by itself'}
              {s.managed &&
                !s.handedTo &&
                !s.team &&
                AGENT_KINDS.filter((a) => a !== asAgent(s.agent)).map((a) => (
                  <button key={a} className="link-btn" title={`A new ${AGENT_LABEL[a]} chat goes on with this work now, with a handover made from this conversation`} onClick={() => void wrap(hub.limitHandover(s.id, a))}>
                    {AGENT_LABEL[a]} goes on
                  </button>
                ))}
              {s.managed &&
                !s.handedTo &&
                !s.team &&
                llms
                  .filter((l) => llmModel(l) !== s.model)
                  .map((l) => (
                    <button key={l.id} className="link-btn" title={`A new chat with your own LLM ${l.name} goes on with this work now, with a handover made from this conversation`} onClick={() => void wrap(hub.limitHandover(s.id, 'claude', llmModel(l)))}>
                      {l.name} goes on
                    </button>
                  ))}
              {s.handedTo && `, ${AGENT_LABEL[s.handedTo.agent]} took it over`}
            </span>
          )}
          {onOtherAgent && (
            <MenuButton
              label="+ Agent"
              title="Bring another agent into this chat"
              items={AGENT_KINDS.filter((a) => a !== asAgent(s.agent)).map((a) => ({
                key: a,
                label: (
                  <>
                    <AgentBadge agent={a} compact />
                    <span>Talk with {AGENT_LABEL[a]} too</span>
                  </>
                ),
                title: `Talk with ${AGENT_LABEL[a]} too: each keeps its own conversation; iAgentHub tells each what the other said`,
                onClick: () => onOtherAgent(a),
              }))}
            />
          )}
          {s.managed && s.alive && s.status === 'idle' && ctxPct >= 0.75 && (
            <button
              className="btn small ghost"
              disabled={handing}
              onClick={() => {
                setHanding(true);
                void hub.handover(s.id).catch((e) => {
                  setHanding(false);
                  onError(errorText(e));
                });
              }}
              title="It writes a handover, and a new instance starts with it. This one stays as it is."
            >
              {handing ? 'Writing a handover…' : 'Continue in a new instance'}
            </button>
          )}
          {(onPrompt || (s.managed && s.alive)) && (
            <span className="tool-group">
              {onPrompt && <PromptMenu onPick={onPrompt} onManage={onManagePrompts} />}
              {s.managed && s.alive && <QueueMenu s={s} others={others} onError={onError} />}
            </span>
          )}
          {folder && (
            <span className="tool-group">
              <button className={`btn small ghost ${filesOn ? 'on' : ''}`} onClick={onFiles} title={`Files Claude changed, Git changes and the editor (${MOD}+Shift+E)`}>
                Files{s.changedFiles?.length ? <span className="btn-count">{s.changedFiles.length}</span> : ''}
              </button>
              <button className="btn small ghost" onClick={onGit} title={`${MOD}+Shift+G`}>
                Git
              </button>
            </span>
          )}
          {s.managed && s.ranThisRun && (splitOn || splitOptions.length > 0) && (
            <span className="split-wrap">
              <button
                className={`btn small ghost ${splitOn ? 'on' : ''}`}
                onClick={() => setMenu((m) => !m)}
                title={splitOn ? 'Add another terminal to this view' : `Several terminals side by side (${MOD}+Shift+D)`}
              >
                {splitOn ? 'Add to view' : 'Side by side'}
              </button>
              {menu && (
                <ViewMenu
                  options={splitOptions}
                  full={splitFull}
                  onClose={() => setMenu(false)}
                  onAdd={(id) => {
                    setMenu(false);
                    onSplit(id);
                  }}
                  onAddAll={() => {
                    setMenu(false);
                    onSplitAll();
                  }}
                />
              )}
            </span>
          )}
          {splitOn && (
            <button className="btn small ghost" onClick={onUnsplit} title={`Back to one terminal (${MOD}+Shift+D)`}>
              One terminal
            </button>
          )}
          <MenuButton
            label={
              <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true">
                <circle cx="3" cy="7" r="1.3" fill="currentColor" />
                <circle cx="7" cy="7" r="1.3" fill="currentColor" />
                <circle cx="11" cy="7" r="1.3" fill="currentColor" />
              </svg>
            }
            ariaLabel="More"
            title="More"
            className="icon-only"
            items={[
              ...(folder ? [{ key: 'folder', label: 'Open folder', title: folder, onClick: () => void wrap(hub.openFolder(folder)) }] : []),
              ...(onNewWindow
                ? [{ key: 'window', label: 'New window', title: 'Another iAgentHub window with its own list, showing this chat, on another screen when there is one', onClick: onNewWindow }]
                : []),
            ]}
          />
          {(s.managed || s.status === 'ended') && <span className="tool-sep" aria-hidden="true" />}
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
              <button className="btn small primary" onClick={onResume} title={s.openOn ? `Open on ${s.openOn}: closes it there and continues it here` : undefined}>
                {s.openOn ? 'Take over' : 'Continue'}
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
      <SubAgentsPanel s={s} />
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

type ModalKind = 'new' | 'team' | 'review' | 'history' | 'settings' | 'git' | 'setup' | 'board' | 'overview' | 'daily' | 'automation' | null;

/**
 * The whole app. secondary: another window of it (on a second screen, say), with its own list and chat; things that
 * happen once (first-start setup, reopening chats, missed tasks) stay in the main window.
 */
export function App({ secondary = false, startId }: { secondary?: boolean; startId?: string } = {}) {
  const [sessions, setSessions] = useState<HubSession[]>([]);
  const [remoteChats, setRemoteChats] = useState<RemoteChat[]>([]);
  const [remoteWraps, setRemoteWraps] = useState<RemoteWrap[]>([]);
  const [remote, setRemote] = useState<{ peerId: string; id: string } | null>(null);
  const currentRemote = remoteChats.find((c) => c.peerId === remote?.peerId && c.id === remote.id);
  const [selectedId, setSelectedId] = useState<string | null>(startId ?? null);
  /** Terminals shown side by side (two or more), in order. */
  /**
   * Side-by-side views: several can be kept. The one shown is the one with the selected terminal; picking a
   * terminal that is in none shows it alone, and the views stay for when you pick one of theirs again.
   */
  const [views, setViews] = useState<string[][]>([]);
  const selRef = useRef<string | null>(null);
  const [viewAllTick, setViewAllTick] = useState(0);
  const [gridMode, setGridMode] = useState<GridMode>(() => {
    try {
      const m = localStorage.getItem('gridMode');
      return m === 'columns' || m === 'rows' ? m : 'grid';
    } catch {
      return 'grid';
    }
  });
  const [modal, setModal] = useState<ModalKind>(null);
  const [newCwd, setNewCwd] = useState<string | undefined>();
  /** The group a new instance goes into, from the + of a project in it. */
  const [newGroup, setNewGroup] = useState<string | undefined>();
  const [hooks, setHooks] = useState<HooksState | null>(null);
  const [prefs, setPrefs] = useState<Prefs | null>(null);
  const [version, setVersion] = useState('');
  const [restore, setRestore] = useState<string[]>([]);
  const [cutOff, setCutOff] = useState<string[]>([]);
  const [toast, setToast] = useState('');
  const [filesOn, setFilesOn] = useState(false);
  const [openFiles, setOpenFiles] = useState<Record<string, string>>({});
  const [settingsSection, setSettingsSection] = useState<string | undefined>();
  // Workflows, scheduled tasks and statistics have pages of their own; these say which tab opens.
  const [autoTab, setAutoTab] = useState<AutomationTab>();
  const [dailyTab, setDailyTab] = useState<'day' | 'stats'>();
  const openAutomation = (tab: AutomationTab) => {
    setAutoTab(tab);
    setModal('automation');
  };
  const openDaily = (tab: 'day' | 'stats') => {
    setDailyTab(tab);
    setModal('daily');
  };
  const [accessState, setAccessState] = useAccess();
  // Requests the user put off with Later. A new request opens the window again.
  const [laterIds, setLaterIds] = useState<string[]>([]);
  const pendingAccess = accessState?.pending ?? [];
  const accessOpen = pendingAccess.some((p) => !laterIds.includes(p.id));
  const [, setTick] = useState(0);
  const sizeRef = useRef({ cols: 120, rows: 34 });
  const [teams, setTeams] = useState<Team[]>([]);
  const [chats, setChats] = useState<SharedChat[]>([]);
  useEffect(() => {
    void hub
      .chats()
      .then(setChats)
      .catch(() => {});
    return hub.onChats(setChats);
  }, []);
  /** Chats moved to another window (chat id → window): this window does not show their terminal. */
  const [detached, setDetached] = useState<Record<string, number>>({});
  const crossChecks = useCrossChecks();
  useEffect(() => {
    void hub
      .detached()
      .then(setDetached)
      .catch(() => {});
    return hub.onDetached(setDetached);
  }, []);
  /** The team whose plan is open. */
  const [planTeam, setPlanTeam] = useState<string | null>(null);
  const [wrapTeam, setWrapTeam] = useState<string | null>(null);
  const [autoTeam, setAutoTeam] = useState<string | null>(null);
  // What the list next to the rail shows; remembered on this computer.
  const [sideView, setSideViewState] = useState<SideView>(() => {
    const v = localStorage.getItem('iagenthub.sideView') as SideView | null;
    return v && SIDE_VIEWS.includes(v) ? v : 'instances';
  });
  const setSideView = useCallback((v: SideView) => {
    setSideViewState(v);
    localStorage.setItem('iagenthub.sideView', v);
  }, []);
  /** A team's manager whose branch is being reviewed. */
  const [reviewOne, setReviewOne] = useState<string | null>(null);
  useEffect(() => {
    void hub
      .teams()
      .then(setTeams)
      .catch(() => {});
    return hub.onTeams(setTeams);
  }, []);
  const restoreChecked = useRef(false);

  useEffect(() => {
    void hub.list().then(setSessions);
    void hub.remoteChats().then(setRemoteChats);
    void hub.remoteWraps().then(setRemoteWraps);
    void hub.hooks().then(setHooks);
    void hub.prefs().then(setPrefs);
    void hub.info().then((i) => setVersion(i.version));
    const offs = [
      hub.onSessions(setSessions),
      hub.onRemoteChats(setRemoteChats),
      hub.onRemoteWraps(setRemoteWraps),
      hub.onWorkflowNotice(setToast),
      hub.onPrefs(setPrefs),
      hub.onSound(({ kind, volume }) => playSound(kind, volume)),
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
        // Development aid (IAGENTHUB_TEST_MODAL=view-all): every running terminal side by side.
        if (cmd === 'view-all' || cmd === 'view-review') {
          setViewAllTick((t) => t + 1);
          if (cmd === 'view-review') setTimeout(() => setModal('review'), 600);
          return;
        }
        if (cmd === 'schedules' || cmd === 'workflows') {
          setAutoTab(cmd);
          setModal('automation');
          return;
        }
        if (['access', 'google', 'agents', 'telegram', 'discord', 'prompts', 'updates', 'devices'].includes(cmd)) {
          setSettingsSection(cmd);
          setModal('settings');
          return;
        }
        setModal(cmd === 'history' ? 'history' : cmd === 'settings' ? 'settings' : cmd === 'git' ? 'git' : cmd === 'setup' ? 'setup' : cmd === 'team' ? 'team' : 'new');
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
    if (!prefs || setupChecked.current || prefs.setupSeen || secondary) return;
    setupChecked.current = true;
    void Promise.all([hub.tools(), hub.github()]).then(([t, g]) => {
      if (t.some((x) => !x.installed && !x.optional) || !g.loggedIn) setModal((m) => m ?? 'setup');
      else void hub.setPrefs({ setupSeen: true });
    });
  }, [prefs]);

  useEffect(() => {
    if (!prefs || restoreChecked.current) return;
    restoreChecked.current = true;
    if (secondary) return;
    if (prefs.restoreMode === 'ask') {
      void hub.restoreList().then(setRestore);
      void hub.cutOffList().then(setCutOff);
    }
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
    return byProject(act, root);
  }, [sessions, root]);
  const active = useMemo(() => activeGroups.flatMap((g) => g.items), [activeGroups]);
  const closed = useMemo(() => nestOpened(sessions.filter((s) => s.managed && !s.alive).sort((a, b) => b.updatedAt - a.updatedAt)), [sessions]);
  const external = useMemo(() => sessions.filter((s) => !s.managed).sort((a, b) => b.updatedAt - a.updatedAt), [sessions]);
  // Groups the user made: open instances first, then closed ones. They leave the Active and Closed lists.
  const userGroups = useMemo(() => {
    const m = new Map<string, HubSession[]>();
    for (const s of [...active, ...closed]) if (s.group) (m.get(s.group) ?? m.set(s.group, []).get(s.group)!).push(s);
    return [...m.entries()].sort((a, b) => a[0].localeCompare(b[0], undefined, { sensitivity: 'base' })).map(([name, items]) => ({ name, items: byProject(items, root).flatMap((p) => p.items) }));
  }, [active, closed, root]);
  const groupNames = useMemo(() => userGroups.map((g) => g.name), [userGroups]);
  const shownActiveGroups = useMemo(() => activeGroups.map((g) => ({ ...g, items: g.items.filter((s) => !s.group) })).filter((g) => g.items.length), [activeGroups]);
  const shownActive = useMemo(() => active.filter((s) => !s.group), [active]);
  const shownClosed = useMemo(() => closed.filter((s) => !s.group), [closed]);
  // Search in the list: names, folders and branches at once, what was said a moment later.
  const [query, setQuery] = useState('');
  const [said, setSaid] = useState<Map<string, string>>(new Map());
  const [searching, setSearching] = useState(false);
  const q = query.trim().toLowerCase();
  const seenRemote = remoteChats.filter((c) => !q || [c.name, c.peerName, c.answer].join(' ').toLowerCase().includes(q));
  useEffect(() => {
    if (q.length < 2) {
      setSaid(new Map());
      setSearching(false);
      return;
    }
    setSearching(true);
    let stale = false;
    const t = setTimeout(() => {
      void hub
        .searchInstances(q)
        .then((hits) => !stale && setSaid(new Map(hits.map((h) => [h.id, h.snippet]))))
        .catch(() => {})
        .finally(() => !stale && setSearching(false));
    }, 350);
    return () => {
      stale = true;
      clearTimeout(t);
    };
  }, [q]);
  // "Active only": closed instances leave the list. A search still finds them, so nothing is lost.
  const activeOnly = !!prefs?.activeOnly && !q;
  // Only the chats another computer started here.
  const [fromOthers, setFromOthers] = useState(false);
  const anyFromOthers = sessions.some((s) => s.managed && s.startedFrom);
  const onlyFromOthers = fromOthers && anyFromOthers;
  const shows = useCallback(
    (s: HubSession) => {
      if (activeOnly && !s.alive) return false;
      if (onlyFromOthers && !s.startedFrom) return false;
      if (!q) return true;
      if (said.has(s.id)) return true;
      const hay = [displayName(s), s.name, s.aiTitle, s.firstPrompt, s.lastAssistant, s.summary, s.cwd, s.worktreePath, s.gitBranch, s.group].filter(Boolean).join('\n').toLowerCase();
      return q.split(/\s+/).every((t) => hay.includes(t));
    },
    [q, said, activeOnly, onlyFromOthers],
  );
  const hiddenClosed = activeOnly ? sessions.filter((s) => !s.alive).length : 0;
  const collapsedSaved = useMemo(() => new Set(prefs?.collapsedGroups ?? []), [prefs]);
  // While searching every group is open, so a hit is never hidden.
  const collapsed = useMemo(() => (q ? new Set<string>() : collapsedSaved), [q, collapsedSaved]);
  const seenGroups = useMemo(() => userGroups.map((g) => ({ ...g, items: g.items.filter(shows) })).filter((g) => g.items.length), [userGroups, shows]);
  const seenActiveGroups = useMemo(() => shownActiveGroups.map((g) => ({ ...g, items: g.items.filter(shows) })).filter((g) => g.items.length), [shownActiveGroups, shows]);
  const seenActive = useMemo(() => shownActive.filter(shows), [shownActive, shows]);
  const seenExternal = useMemo(() => external.filter(shows), [external, shows]);
  const seenClosed = useMemo(() => shownClosed.filter((s) => shows(s) && !remoteChats.some((c) =>
    c.conversation && c.conversation === s.claudeSessionId && c.agent === (s.agent ?? 'claude') && c.peerName === s.openOn
  )), [shownClosed, shows, remoteChats]);
  const ordered = useMemo(
    () => [...seenGroups.flatMap((g) => (collapsed.has(g.name) ? [] : g.items)), ...seenActive, ...seenExternal, ...seenClosed],
    [seenGroups, collapsed, seenActive, seenExternal, seenClosed],
  );
  const found = seenGroups.reduce((n, g) => n + g.items.length, 0) + seenActive.length + seenExternal.length + seenClosed.length + seenRemote.length;
  const [groupInfo, setGroupInfo] = useState<Record<string, GroupInfo>>({});
  const [groupTools, setGroupTools] = useState<{ name: string; x: number; y: number } | null>(null);
  const [groupModal, setGroupModal] = useState<{ name: string; what: 'message' | 'notes' } | null>(null);
  const [paletteOn, setPaletteOn] = useState(false);
  const [savedPrompts, setSavedPrompts] = useState<SavedPrompt[]>([]);
  useEffect(() => {
    void hub.groups().then(setGroupInfo);
    return hub.onGroupInfo(setGroupInfo);
  }, []);
  const changeGroupInfo = (name: string, patch: Partial<GroupInfo>) =>
    void hub
      .setGroupInfo(name, patch)
      .then(setGroupInfo)
      .catch((e) => setToast(errorText(e)));
  const openGroup = async (items: HubSession[]) => {
    for (const s of items) {
      try {
        if (!(await continueHere(s.agent ?? 'claude', s.claudeSessionId, setToast, s.openOn))) continue;
        await hub.restart(s.id, sizeRef.current.cols, sizeRef.current.rows);
      } catch (e) {
        setToast(errorText(e));
      }
    }
  };
  // Switching computers: everything open on another computer comes here at once.
  const [waitingThere, setWaitingThere] = useState<Record<string, number>>({});
  useEffect(() => {
    const set = (st: DevicesState) => setWaitingThere(Object.fromEntries(st.peers.filter((p) => p.openWaiting).map((p) => [p.name, p.openWaiting])));
    void hub.devices().then(set).catch(() => {});
    return hub.onDevices(set);
  }, []);
  const openThere = useMemo(() => {
    const m = new Map<string, number>();
    for (const s of sessions) if (s.managed && !s.alive && s.openOn) m.set(s.openOn, (m.get(s.openOn) ?? 0) + 1);
    // Also the ones that are not in the list yet, because their project has no folder here.
    for (const [where, n] of Object.entries(waitingThere)) m.set(where, (m.get(where) ?? 0) + n);
    return [...m.entries()];
  }, [sessions, waitingThere]);
  const [moving, setMoving] = useState<{ where: string; text: string } | null>(null);
  /** Which one is being taken over, in front of what happens to it. */
  const step = useRef('');
  const [takeOverPick, setTakeOverPick] = useState<TakeOverPickData | null>(null);
  const [takeOverReport, setTakeOverReport] = useState<TakeOverReportData | null>(null);
  useEffect(() => hub.onTakeOverProgress((p) => setMoving((m) => (m && m.where === p.where ? { ...m, text: step.current ? `${step.current}, ${p.text}` : p.text } : m))), []);
  const takeAll = async (where: string, next = false) => {
    if (moving && !next) return;
    let again = false;
    setMoving({ where, text: 'Looking at what is open there…' });
    try {
      const plan = await hub.takeOverPlan(where);
      let all = plan.groups.flat();
      if (all.length || plan.waiting?.length) {
        const ids = await new Promise<string[] | 'again' | null>((answer) => setTakeOverPick({ where, plan, answer }));
        setTakeOverPick(null);
        // A project got its folder here: its chats are in the list now.
        if (ids === 'again') return void (again = true);
        if (!ids) return;
        // The ones left out stay open there.
        plan.groups = plan.groups.map((g) => g.filter((x) => ids.includes(x.id))).filter((g) => g.length);
        all = plan.groups.flat();
        await hub.takeOverBegin(where, ids);
      }
      // What did not come over, each with why and what to do: the others go on, and it is shown together at the end.
      const failed: TakeOverFailure[] = [];
      let n = 0;
      let first = '';
      // A team comes over whole or not at all: its manager must not be closed there while work of its workers is not on Git.
      const teamsHere = new Map(all.map((x) => [x.id, sessions.find((s) => s.id === x.id)?.team] as const));
      for (const team of new Set([...teamsHere.values()].filter((t) => t?.role === 'manager').map((t) => t!.id))) {
        const missing = await hub.remoteTeamMissing(where, team);
        if (!missing) continue;
        const name = teams.find((t) => t.id === team)?.name ?? 'This team';
        for (const x of all) if (teamsHere.get(x.id)?.id === team) failed.push({ ...x, error: `${name} on ${where} has work that is not on Git yet: ${missing}. Wrap up and push there puts all of it on Git; then Take over again.`, there: true });
        plan.groups = plan.groups.map((g) => g.filter((x) => teamsHere.get(x.id)?.id !== team)).filter((g) => g.length);
      }
      for (const g of plan.groups) {
        const label = g.length === 1 ? g[0].name : `${g[0].name} and ${g.length - 1} more`;
        step.current = `${n + 1} of ${all.length}: ${label}`;
        setMoving({ where, text: step.current });
        let busy: string[] = [];
        try {
          // Its folder here is settled before anything closes there.
          // The first one asks the other computer for the latest; taking over does it again for each.
          for (const x of g) if (!(await placeFirst(x.id, setToast, n === 0 && x === g[0]))) throw new Error(`No folder was chosen for ${x.name}, so it stays open on ${where}.`);
          busy = await hub.takeOverGroup(where, g.map((x) => x.id));
        } catch (e) {
          for (const x of g) failed.push({ ...x, error: errorText(e), there: true });
          n += g.length;
          continue;
        }
        for (const x of g) {
          step.current = `${++n} of ${all.length}: ${x.name}`;
          setMoving({ where, text: `${step.current}, starting` });
          try {
            await hub.restart(x.id, sizeRef.current.cols, sizeRef.current.rows);
            await hub.takeOverStarted(x.id, busy.includes(x.id) ? where : undefined);
            first ||= x.id;
          } catch (e) {
            failed.push({ ...x, error: errorText(e) });
            await hub.takeOverStarted(x.id, undefined, errorText(e)).catch(() => {});
          }
        }
      }
      // One that is closed there although it did not come here can be started here from the window.
      const left = failed.length ? await hub.takeOverLeft().catch(() => null) : null;
      for (const f of failed) if (left?.items.some((x) => x.id === f.id)) f.there = false;
      if (first) select(first);
      const started = all.length - failed.length;
      if (failed.length || (plan.missing && !all.length)) setTakeOverReport({ kind: 'done', where, started, failed, waiting: plan.waiting, notListed: plan.missing });
      else setToast(`${started} chat${started === 1 ? '' : 's'} taken over from ${where}.`);
    } catch (e) {
      setToast(errorText(e));
    } finally {
      step.current = '';
      setMoving(null);
      if (again) void lookAgain.current(where, true);
    }
  };
  // Above the chats here, and also above a chat of that computer while it is open.
  const wrapsHere = secondary ? null : <RemoteWraps wraps={remoteWraps} open={remote?.id} onOpen={(peerId, id) => setRemote({ peerId, id })} onTakeOver={(where) => void takeAll(where)} onError={setToast} />;
  const lookAgain = useRef(takeAll);
  lookAgain.current = takeAll;
  // Closed there, and iAgentHub ended before they started here: they are offered again.
  useEffect(() => {
    if (secondary) return;
    void hub.takeOverLeft().then((l) => l && setTakeOverReport({ kind: 'done', where: l.where, started: 0, failed: l.items })).catch(() => {});
  }, []);
  const [groupMenu, setGroupMenu] = useState<{ s: HubSession; x: number; y: number } | null>(null);
  const [newFrom, setNewFrom] = useState<HubSession | null>(null);
  const [moveChat, setMoveChat] = useState<HubSession | null>(null);
  const [moveTo, setMoveTo] = useState<{ project?: string; newProject?: string } | undefined>(undefined);
  // A chat's agent asked to move it (the user told it to): Move to a project opens with that project chosen.
  const [moveAsk, setMoveAsk] = useState<{ id: string; to: { project?: string; newProject?: string } } | null>(null);
  useEffect(() => hub.onAskMove(setMoveAsk), []);
  useEffect(() => {
    if (!moveAsk) return;
    const s = sessions.find((x) => x.id === moveAsk.id);
    setMoveAsk(null);
    if (!s) return;
    setMoveTo(moveAsk.to);
    setMoveChat(s);
  }, [moveAsk, sessions]);
  // The No project folder: Move to a project copies files only from there.
  const [scratch, setScratch] = useState('');
  useEffect(() => {
    void hub.chatFolder().then(setScratch).catch(() => {});
  }, []);
  const inScratch = (s: HubSession) => !!scratch && s.cwd.replace(/[\\/]+$/, '').toLowerCase() === scratch.replace(/[\\/]+$/, '').toLowerCase();
  const [deleting, setDeleting] = useState<DeleteTarget | null>(null);
  /** Several chats being selected in the list; null while not. */
  const [picks, setPicks] = useState<ReadonlySet<string> | null>(null);
  const lastPick = useRef<string | null>(null);
  const [deletingMany, setDeletingMany] = useState<DeleteItem[] | null>(null);
  const selected = sessions.find((s) => s.id === selectedId) ?? null;
  const attention = [...active, ...external, ...closed].filter((s) => s.status === 'waiting' || s.status === 'error');
  const workingCount = sessions.filter((s) => s.status === 'working').length;
  // A chat moved to another window has its terminal there only (two would take its size from each other).
  const terminals = sessions.filter((s) => s.managed && s.ranThisRun && detached[s.id] === undefined);
  const selectedElsewhere = !!selectedId && detached[selectedId] !== undefined;
  const isTerm = (s: HubSession | null | undefined) => !!s && s.managed && s.ranThisRun;
  // The grid shows while the selected instance is one of its terminals.
  selRef.current = selectedId;
  const view = useMemo(() => views.find((v) => !!selectedId && v.includes(selectedId)) ?? [], [views, selectedId]);
  /** Changes the view that is shown (the one with the selected terminal); [] closes it. */
  const setView = (u: string[] | ((v: string[]) => string[])) =>
    setViews((vs) => {
      const sel = selRef.current;
      const i = vs.findIndex((v) => !!sel && v.includes(sel));
      const next = (typeof u === 'function' ? u(i >= 0 ? vs[i] : []) : u).slice(0, MAX_PANES);
      const rest = (i >= 0 ? vs.filter((_, k) => k !== i) : vs).map((v) => v.filter((x) => !next.includes(x))).filter((v) => v.length >= 2);
      return next.length >= 2 ? [...rest, next] : rest;
    });
  /** Adds a new view next to the ones kept; a terminal is in one view at a time. */
  const addView = (ids: string[]) =>
    setViews((vs) => {
      const next = ids.slice(0, MAX_PANES);
      const rest = vs.map((v) => v.filter((x) => !next.includes(x))).filter((v) => v.length >= 2);
      return next.length >= 2 ? [...rest, next] : rest;
    });
  const panes = useMemo(() => view.map((id) => terminals.find((t) => t.id === id)).filter((t): t is HubSession => !!t), [view, terminals]);
  const gridOn = panes.length >= 2 && panes.some((p) => p.id === selectedId);
  const dictation = useDictationState();
  /** A microphone in the corner of each terminal, once dictation is set up. The terminal leaves it a narrow edge, so it covers nothing. */
  const mics = !!dictation?.enabled && dictation.ready;
  const boxes = useMemo(() => gridBoxes(panes.length, gridMode), [panes.length, gridMode]);
  // Terminals that are in no other view come first, so a new view does not break up one that is kept.
  const inView = (id: string) => views.some((v) => v.includes(id));
  const splitOptions = terminals
    .filter((t) => t.alive && t.id !== selectedId && !(gridOn && panes.some((p) => p.id === t.id)))
    .sort((a, b) => Number(inView(a.id)) - Number(inView(b.id)));
  const addToView = (id: string) =>
    setView((v) => {
      const base = gridOn ? v.filter((x) => panes.some((p) => p.id === x)) : selectedId ? [selectedId] : [];
      return base.includes(id) || base.length >= MAX_PANES ? base : [...base, id];
    });
  const showAll = () => {
    const ids = [selectedId, ...terminals.filter((t) => t.alive && t.id !== selectedId).map((t) => t.id)].filter((x): x is string => !!x);
    addView(ids.slice(0, MAX_PANES));
  };
  useEffect(() => {
    if (viewAllTick) showAll();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [viewAllTick]);
  const removeFromView = (id: string) => {
    const left = panes.filter((p) => p.id !== id).map((p) => p.id);
    setView(left.length >= 2 ? left : []);
    if (id === selectedId && left[0]) setSelectedId(left[0]);
  };
  const changeGridMode = (m: GridMode) => {
    setGridMode(m);
    try {
      localStorage.setItem('gridMode', m);
    } catch {
      /* only remembered for this run */
    }
  };
  /** A saved prompt or a request into one instance: pasted, and sent when it should be. */
  const typeInto = (id: string, text: string, send: boolean) => {
    hub.write(id, asPaste(text));
    if (send) setTimeout(() => hub.write(id, '\r'), 150);
    focusTerminalSoon();
  };
  const managePrompts = () => {
    setSettingsSection('prompts');
    setModal('settings');
  };
  const sendToAll = (text: string) => {
    for (const p of panes) {
      if (!p.alive) continue;
      hub.write(p.id, asPaste(text));
      setTimeout(() => hub.write(p.id, '\r'), 150);
    }
  };

  useEffect(() => {
    if (!selected && ordered.length) setSelectedId(ordered[0].id);
  }, [selected, ordered]);

  useEffect(() => hub.setSelected(selectedId), [selectedId]);

  const select = useCallback(
    (id: string) => {
      // A terminal in a side-by-side view shows that view; any other shows alone. The views stay as they are.
      setRemote(null);
      setSelectedId(id);
      focusTerminalSoon();
    },
    [],
  );

  // In the order on the screen, so Shift takes what is seen in between. Chats on other computers are not among them.
  const pickable = useMemo(
    () => [...seenGroups.flatMap((g) => (collapsed.has(g.name) ? [] : g.items)), ...seenActiveGroups.flatMap((g) => g.items), ...seenClosed].filter((s) => s.managed),
    [seenGroups, collapsed, seenActiveGroups, seenClosed],
  );
  const pickIds = useMemo(() => pickable.map((s) => s.id), [pickable]);
  const pickedIds = shownPicks(pickIds, picks);
  const pickedChats = pickable.filter((s) => picks?.has(s.id));
  const onPick = (s: HubSession, shift: boolean) => {
    // Shift on the first click: from the open chat up to this one.
    setPicks(pickRow(pickIds, new Set(pickedIds), s.id, picks ? lastPick.current : selectedId, shift));
    lastPick.current = s.id;
  };
  const forPicked = async (what: 'kill' | 'remove') => {
    const r = await Promise.allSettled(pickedChats.filter((s) => what === 'remove' || s.alive).map((s) => hub[what](s.id)));
    const bad = r.find((x): x is PromiseRejectedResult => x.status === 'rejected');
    if (bad) setToast(errorText(bad.reason));
    setPicks(null);
  };

  const jumpToAttention = () => {
    if (!attention.length) return;
    const i = attention.findIndex((s) => s.id === selectedId);
    select(attention[(i + 1) % attention.length].id);
  };

  const resumeSelected = async (s: HubSession) => {
    try {
      if (!(await continueHere(s.agent ?? 'claude', s.claudeSessionId, setToast, s.openOn))) return;
      if (s.managed) await hub.restart(s.id, sizeRef.current.cols, sizeRef.current.rows);
      else {
        const id = await hub.resume({ agent: s.agent, claudeSessionId: s.claudeSessionId, cwd: s.cwd, ...sizeRef.current });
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

  const openNew = (cwd?: string, group?: string) => {
    setNewCwd(cwd);
    setNewGroup(group);
    setModal('new');
  };

  const openPalette = () => {
    void hub.prompts().then(setSavedPrompts);
    setPaletteOn(true);
  };
  const commands = (): Command[] => {
    const c = (id: string, title: string, run: () => void): Command => ({ id, kind: 'Command', title, run });
    return [
      ...[...active, ...closed].map((s): Command => ({ id: `i:${s.id}`, kind: 'Instance', title: displayName(s), hint: `${projectOf(s.cwd, root).name}, ${statusLabel(s)}`, run: () => select(s.id) })),
      c('new', 'New instance', () => openNew()),
      c('team', 'Team', () => setModal('team')),
      c('history', 'Past conversations', () => setModal('history')),
      c('board', 'Board', () => setModal('board')),
      c('overview', 'Overview', () => setModal('overview')),
      c('overview-window', 'Overview in its own window (for another screen)', () => void hub.windowOpen('wall').catch((e) => setToast(errorText(e)))),
      c('app-window', 'Another iAgentHub window (for another screen)', () => void hub.windowOpen('app', selectedId ? [selectedId] : []).catch((e) => setToast(errorText(e)))),
      ...(selected?.managed && !selectedElsewhere
        ? [c('new-window', 'Move this chat to a new window', () => void hub.windowOpen('chats', [selected.id]).catch((e) => setToast(errorText(e))))]
        : []),
      c('today', 'Today', () => openDaily('day')),
      c('statistics', 'Statistics', () => openDaily('stats')),
      c('workflows', 'Workflows', () => openAutomation('workflows')),
      c('schedules', 'Scheduled tasks', () => openAutomation('schedules')),
      ...(selected ? [c('git', 'Git', () => setModal('git')), c('files', 'Files', () => setFilesOn(true))] : []),
      ...(selected?.managed && selected.alive
        ? savedPrompts.map((p): Command => ({ id: `p:${p.id}`, kind: 'Prompt', title: p.title, hint: `Prompt for ${displayName(selected)}`, run: () => typeInto(selected.id, p.text, p.send !== false) }))
        : []),
      ...SECTIONS.map((s): Command => ({
        id: `s:${s.id}`,
        kind: 'Settings',
        title: s.label,
        hint: 'Settings',
        run: () => {
          setSettingsSection(s.id);
          setModal('settings');
        },
      })),
    ];
  };

  // App shortcuts run in the capture phase, before the terminal sees the keys.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const mod = isMac ? e.metaKey : e.ctrlKey;
      if (!mod || e.altKey) return;
      const k = e.key.toLowerCase();
      let handled = true;
      if (e.shiftKey && k === 'n') openNew();
      else if (e.shiftKey && k === 't') setModal('team');
      else if (e.shiftKey && k === 'h') setModal('history');
      else if (e.shiftKey && k === 'o') setModal('overview');
      else if (e.shiftKey && /^Digit[1-4]$/.test(e.code)) setSideView(SIDE_VIEWS[Number(e.code.slice(5)) - 1]);
      else if (e.shiftKey && k === 'p') {
        // Not over another window: what is being written there would be in the way.
        if (!document.querySelector('.scrim')) openPalette();
      }
      else if (e.shiftKey && k === 'g' && selected) setModal('git');
      else if (e.shiftKey && k === 'e' && selected) setFilesOn((f) => !f);
      else if (e.shiftKey && k === 'd' && isTerm(selected)) {
        if (gridOn) setView([]);
        else if (splitOptions[0]) addToView(splitOptions[0].id);
      } else if (e.shiftKey && /^arrow(left|right|up|down)$/.test(k) && gridOn) {
        // Ctrl+Shift+arrow: the next terminal in the grid.
        const i = panes.findIndex((p) => p.id === selectedId);
        const next = panes[(i + (k === 'arrowleft' || k === 'arrowup' ? -1 : 1) + panes.length) % panes.length];
        setSelectedId(next.id);
        focusTerminalSoon();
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
  }, [active, ordered, selectedId, select, selected, gridOn, panes, splitOptions]);

  // Files dropped anywhere else in the window (header, panels) go to the selected terminal.
  useEffect(() => {
    const target = selected?.alive && selected.managed ? selected.id : null;
    const onOver = (e: DragEvent) => {
      if (!e.dataTransfer?.types.includes('Files')) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = target && !document.querySelector('.scrim') ? 'copy' : 'none';
    };
    const onDrop = (e: DragEvent) => {
      const files = [...(e.dataTransfer?.files ?? [])];
      if (e.defaultPrevented || !files.length) return;
      e.preventDefault();
      // Never into a chat that is hidden behind an open window.
      if (!target || document.querySelector('.scrim')) return;
      void Promise.all(files.map(async (f) => hub.pathForFile(f) || (await hub.saveDropped(f.name, new Uint8Array(await f.arrayBuffer())))))
        .then((paths) => {
          const text = paths.filter(Boolean).map((p) => (/\s/.test(p) ? `"${p}"` : p)).join(' ');
          if (text) hub.write(target, asPaste(text + ' '));
          showAttached(target, paths);
          focusTerminalSoon();
        })
        .catch((err) => setToast(errorText(err)));
    };
    window.addEventListener('dragover', onOver);
    window.addEventListener('drop', onDrop);
    return () => {
      window.removeEventListener('dragover', onOver);
      window.removeEventListener('drop', onDrop);
    };
  }, [selected?.id, selected?.alive, selected?.managed]);

  const showInfo = selected && (!selected.managed || !selected.ranThisRun);
  const fontSize = prefs?.fontSize ?? 13;
  const gitFolder = selected ? selected.worktreePath || selected.cwd : '';
  const openPath = selected ? (openFiles[selected.id] ?? null) : null;
  const openFile = (p: string) => selected && setOpenFiles((o) => ({ ...o, [selected.id]: p }));
  // A media path clicked in a terminal: relative paths are inside that instance's folder.
  // An image or video dropped or pasted into a terminal also shows in the preview on the right.
  const showAttached = (id: string, paths: string[]) => {
    const media = paths.find((p) => mediaKind(p));
    if (!media) return;
    setFilesOn(true);
    setOpenFiles((o) => ({ ...o, [id]: media }));
  };
  const openFromTerminal = async (s: HubSession, paths: string[]) => {
    const dir = s.worktreePath || s.cwd;
    const full = (p: string) => (/^([a-z]:[\\/]|[\\/]|~)/i.test(p) ? p : joinPath(dir, p.replace(/^\.[\\/]/, '')));
    let abs = '';
    for (const p of paths) if (!abs && (await hub.fileStat(full(p)))) abs = full(p);
    // Not where the path says: the agent may have meant another folder of the project.
    if (!abs) abs = (await hub.locateFile(dir, paths).catch(() => null)) ?? '';
    if (!abs) {
      setToast(`Could not find ${paths[0]} in ${dir}`);
      return;
    }
    setSelectedId(s.id);
    setFilesOn(true);
    setOpenFiles((o) => ({ ...o, [s.id]: abs }));
  };
  const closeFile = () =>
    selected &&
    setOpenFiles((o) => {
      const n = { ...o };
      delete n[selected.id];
      return n;
    });
  // Text goes into the terminal as a paste, so new lines don't send it; the user adds the request and presses Enter.
  const askClaude = selected?.managed && selected.alive ? (text: string) => {
    hub.write(selected.id, asPaste(text));
    focusTerminalSoon();
  } : undefined;
  const restoreBusy = restore.filter((id) => cutOff.includes(id)).length;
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
          {!accessOpen && pendingAccess.length > 0 && (
            <button
              className="count waiting approval-chip"
              onClick={() => setLaterIds([])}
              title={`${pendingAccess[0].instance} is waiting for your OK to use ${pendingAccess[0].entryName}. Click to answer.`}
            >
              <i />
              {pendingAccess.length === 1 ? 'Approval waiting' : `Approvals waiting: ${pendingAccess.length}`}
            </button>
          )}
        </div>
        <div className="drag-space" />
        <UsageMeter />
        <DictationControl
          sessions={sessions}
          selectedId={remote ? null : selectedId}
          onSelect={select}
          onError={setToast}
          onSetup={() => {
            setSettingsSection('dictation');
            setModal('settings');
          }}
        />
        <button
          className="tb-btn tb-icon"
          onClick={() => void hub.windowOpen('app', selectedId ? [selectedId] : []).catch((e) => setToast(errorText(e)))}
          title="Another iAgentHub window, with its own list of chats (on another screen when there is one)"
          aria-label="Another window"
        >
          <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
            <rect x="1.5" y="3" width="8.5" height="7" rx="1.2" fill="none" stroke="currentColor" strokeWidth="1.3" opacity="0.6" />
            <rect x="6" y="6" width="8.5" height="7" rx="1.2" fill="none" stroke="currentColor" strokeWidth="1.4" />
          </svg>
        </button>
        <button className="tb-btn tb-icon" onClick={() => setModal('settings')} title={`Settings (${MOD}+,)`} aria-label="Settings">
          <Icon name="settings" />
        </button>
        <button className="tb-btn primary" onClick={() => openNew()} title={`${MOD}+Shift+N`}>
          <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true"><path d="M6 1.5v9M1.5 6h9" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" /></svg>
          New instance
        </button>
      </header>

      <UpdateBanner
        onDetails={() => {
          setSettingsSection('updates');
          setModal('settings');
        }}
      />
      <CodexUpdateBanner
        onDetails={() => {
          setSettingsSection('updates');
          setModal('settings');
        }}
      />
      <div className="body">
        <Rail
          view={sideView}
          onView={setSideView}
          needsYou={attention.length}
          plans={teams.filter((t) => t.plan && !t.ready).length}
          onHistory={() => setModal('history')}
          onToday={() => openDaily('day')}
          onWorkflows={() => openAutomation('workflows')}
          onBoard={() => setModal('board')}
          onOverview={() => setModal('overview')}
          onSettings={() => setModal('settings')}
        />
        <aside className="sidebar">
          {sideView === 'groups' && (
            <GroupsPanel
              groups={userGroups}
              info={groupInfo}
              onShow={(name) => {
                setSideView('instances');
                if (collapsedSaved.has(name)) updatePrefs({ collapsedGroups: [...collapsedSaved].filter((n) => n !== name) });
                const g = userGroups.find((x) => x.name === name);
                const first = g?.items.find((s) => s.alive) ?? g?.items[0];
                if (first) select(first.id);
              }}
              onTools={(name, x, y) => setGroupTools({ name, x, y })}
              onNotes={(name) => setGroupModal({ name, what: 'notes' })}
              onMessage={(name) => setGroupModal({ name, what: 'message' })}
              onOpenAll={(name) => void openGroup((userGroups.find((g) => g.name === name)?.items ?? []).filter((s) => s.managed && !s.alive))}
            />
          )}
          {sideView === 'teams' && (
            <TeamsPanel
              teams={teams}
              sessions={sessions}
              selectedId={selectedId}
              onSelect={select}
              onPlan={setPlanTeam}
              onNew={() => setModal('team')}
              onStartManager={(teamId) => {
                const m = teams.find((t) => t.id === teamId)?.managerId;
                void hub
                  .teamStartManager(teamId, sizeRef.current.cols, sizeRef.current.rows)
                  .then(() => m && select(m))
                  .catch((e) => setToast(errorText(e)));
              }}
              onWrap={setWrapTeam}
              onDelete={(teamId, close) => void hub.teamRemove(teamId, close).catch((e) => setToast(errorText(e)))}
            />
          )}
          {sideView === 'projects' && <ProjectsPanel sessions={sessions} selectedId={selectedId} onSelect={select} onNew={(cwd) => openNew(cwd)} />}
          {sideView === 'instances' && (
          <>
          {(sessions.length > 0 || remoteChats.length > 0) && (
            <div className="side-search">
              <svg width="13" height="13" viewBox="0 0 16 16" aria-hidden="true">
                <circle cx="7" cy="7" r="4.8" fill="none" stroke="currentColor" strokeWidth="1.6" />
                <path d="M10.6 10.6L14 14" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
              </svg>
              <input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') {
                    e.stopPropagation();
                    setQuery('');
                  }
                  if (e.key === 'Enter' && ordered[0]) select(ordered[0].id);
                }}
                placeholder="Search names and conversations"
                aria-label="Search instances"
                spellCheck={false}
              />
              {query && (
                <button className="icon-btn subtle" onClick={() => setQuery('')} aria-label="Clear search" title="Clear (Esc)">
                  <svg width="10" height="10" viewBox="0 0 12 12"><path d="M2.5 2.5l7 7M9.5 2.5l-7 7" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" /></svg>
                </button>
              )}
              <button
                className={`active-only ${prefs?.activeOnly ? 'on' : ''}`}
                aria-pressed={!!prefs?.activeOnly}
                title={prefs?.activeOnly ? 'Showing only running instances. Click to show closed ones too.' : 'Show only running instances'}
                onClick={() => updatePrefs({ activeOnly: !prefs?.activeOnly })}
              >
                Active
              </button>
              {anyFromOthers && (
                <button
                  className={`active-only from-filter ${onlyFromOthers ? 'on' : ''}`}
                  aria-pressed={onlyFromOthers}
                  title={onlyFromOthers ? 'Showing only chats another computer started here. Click to show all.' : 'Show only chats another computer started here'}
                  onClick={() => setFromOthers(!onlyFromOthers)}
                >
                  Remote
                </button>
              )}
            </div>
          )}
          <div
            className="groups"
            onKeyDown={(e) => {
              if (e.key === 'Escape' && picks) {
                e.stopPropagation();
                setPicks(null);
              }
            }}
          >
            {q && (
              <p className="search-note">
                {found === 0 ? (searching ? 'Searching…' : 'Nothing found here.') : `${found} found${searching ? ', still looking in conversations…' : ''}`}
                {found === 0 && !searching && (
                  <>
                    {' '}
                    <button className="link-btn" onClick={() => setModal('history')}>
                      Search past conversations
                    </button>
                  </>
                )}
              </p>
            )}
            {!q &&
              openThere.map(([where, n]) => (
                <div key={where} className="takeover-bar" role="status">
                  {moving?.where === where ? (
                    <span className="tb-text"><span className="rc-pulse" aria-hidden="true" />{moving.text}</span>
                  ) : (
                    <span className="tb-text">{n} chat{n === 1 ? '' : 's'} open on {where}</span>
                  )}
                  <button className="btn small primary" disabled={!!moving} onClick={() => void takeAll(where)} title={`Choose which chats open on ${where} continue here`}>
                    Take over…
                  </button>
                </div>
              ))}
            <Group title="On other computers" count={seenRemote.length}>
              {seenRemote.map((c) => (
                <RemoteRow key={c.peerId + c.id} chat={c} selected={remote?.peerId === c.peerId && remote.id === c.id} onOpen={() => setRemote({ peerId: c.peerId, id: c.id })} />
              ))}
            </Group>
            {seenGroups.map((g) => (
              <UserGroup
                key={g.name}
                name={g.name}
                items={g.items}
                collapsed={collapsed.has(g.name)}
                info={groupInfo[g.name] ?? NO_INFO}
                onTools={(x, y) => setGroupTools({ name: g.name, x, y })}
                onToggle={() => {
                  const next = new Set(collapsedSaved);
                  if (next.has(g.name)) next.delete(g.name);
                  else next.add(g.name);
                  updatePrefs({ collapsedGroups: [...next] });
                }}
                onRename={(to) => {
                  void hub.setGroup(
                    g.items.map((s) => s.id),
                    to,
                  );
                  // With a search running only some of its instances move, so the data stays with the group.
                  if (g.items.length === userGroups.find((x) => x.name === g.name)?.items.length) void hub.renameGroupInfo(g.name, to).then(setGroupInfo);
                  if (collapsedSaved.has(g.name)) updatePrefs({ collapsedGroups: [...collapsedSaved].map((n) => (n === g.name ? to : n)) });
                }}
              >
                {byProject(g.items, root).map((p) => (
                  <div key={p.key} className="project-group">
                    <ProjectLabel p={p} group={g.name} onNew={() => openNew(p.items[0].cwd, g.name)} />
                    {p.items.map((s) => (
                      <SessionRow
                        key={s.id}
                        s={s}
                        index={s.alive ? active.indexOf(s) : undefined}
                        selected={s.id === selectedId}
                        side={gridOn && s.id !== selectedId && view.includes(s.id)}
                        onClick={() => select(s.id)}
                        onMenu={(x, mx, my) => setGroupMenu({ s: x, x: mx, y: my })}
                        picks={picks}
                        onPick={onPick}
                        onNewFrom={(x) => setNewFrom(x)}
                        snippet={q ? said.get(s.id) : undefined}
                        nest={nestInfo(s, g.items, sessions)}
                      />
                    ))}
                  </div>
                ))}
              </UserGroup>
            ))}
            <Group title="Active" count={seenActive.length}>
              {seenActiveGroups.map((g) => (
                <div key={g.key} className="project-group">
                  <ProjectLabel p={g} onNew={() => openNew(g.items[0].cwd)} />
                  {g.items.map((s) => (
                    <SessionRow
                      key={s.id}
                      s={s}
                      index={active.indexOf(s)}
                      selected={s.id === selectedId}
                      side={gridOn && s.id !== selectedId && view.includes(s.id)}
                      onClick={() => select(s.id)}
                      onMenu={(x, mx, my) => setGroupMenu({ s: x, x: mx, y: my })}
                      picks={picks}
                      onPick={onPick}
                    onNewFrom={(x) => setNewFrom(x)}
                      snippet={q ? said.get(s.id) : undefined}
                      nest={nestInfo(s, g.items, sessions)}
                    />
                  ))}
                </div>
              ))}
            </Group>
            <Group title="Outside iAgentHub" count={seenExternal.length}>
              {seenExternal.map((s) => (
                <SessionRow key={s.id} s={s} selected={s.id === selectedId} onClick={() => select(s.id)} snippet={q ? said.get(s.id) : undefined} />
              ))}
            </Group>
            <Group title="Closed" count={seenClosed.length}>
              {seenClosed.map((s) => (
                <SessionRow
                  key={s.id}
                  s={s}
                  selected={s.id === selectedId}
                  onClick={() => select(s.id)}
                  onMenu={(x, mx, my) => setGroupMenu({ s: x, x: mx, y: my })}
                  picks={picks}
                  onPick={onPick}
                    onNewFrom={(x) => setNewFrom(x)}
                  snippet={q ? said.get(s.id) : undefined}
                  nest={nestInfo(s, seenClosed, sessions)}
                />
              ))}
            </Group>
            {hiddenClosed > 0 && (
              <p className="sidebar-hint">
                {hiddenClosed} closed {hiddenClosed === 1 ? 'instance is' : 'instances are'} hidden.{' '}
                <button className="link-btn" onClick={() => updatePrefs({ activeOnly: false })}>
                  Show all
                </button>
              </p>
            )}
            {sessions.length === 0 && !remoteChats.length && <p className="sidebar-empty">Instances you start show up here.</p>}
            {!q && sessions.length > 0 && userGroups.length === 0 && <p className="sidebar-hint">Right-click an instance to put it in a group.</p>}
          </div>
          {picks && (
            <PickBar count={pickedChats.length} total={pickIds.length} onAll={() => setPicks(new Set(pickIds))} onNone={() => setPicks(new Set())} onCancel={() => setPicks(null)}>
              {pickedChats.some((s) => s.alive) && (
                <ConfirmButton
                  label="Close"
                  confirmLabel={pickedChats.some((s) => s.alive && s.status === 'working') ? 'Some are working! Close?' : 'Close them?'}
                  title="Ends their agents. The conversations stay saved and can be continued."
                  danger
                  onConfirm={() => void forPicked('kill')}
                />
              )}
              <ConfirmButton
                label="Remove from list"
                confirmLabel={pickedChats.some((s) => s.alive && s.status === 'working') ? 'Some are working! Remove?' : 'Remove them?'}
                title="Nothing is deleted: the conversations stay saved and can be continued from Past conversations."
                danger
                disabled={!pickedChats.length}
                onConfirm={() => void forPicked('remove')}
              />
              <button
                className="btn small danger"
                disabled={!pickedChats.length}
                onClick={() =>
                  setDeletingMany(pickedChats.map((s) => ({ id: s.id, sessionId: s.claudeSessionId || undefined, agent: s.agent, title: displayName(s), open: s.alive, working: s.alive && s.status === 'working' })))
                }
              >
                Delete for good…
              </button>
            </PickBar>
          )}
          </>
          )}
          {groupTools && (
            <GroupToolsMenu
              name={groupTools.name}
              items={userGroups.find((g) => g.name === groupTools.name)?.items ?? []}
              info={groupInfo[groupTools.name] ?? NO_INFO}
              x={groupTools.x}
              y={groupTools.y}
              onClose={() => setGroupTools(null)}
              onInfo={(p) => changeGroupInfo(groupTools.name, p)}
              onOpenAll={() => {
                void openGroup((userGroups.find((g) => g.name === groupTools.name)?.items ?? []).filter((s) => s.managed && !s.alive));
                setGroupTools(null);
              }}
              onMessage={() => {
                setGroupModal({ name: groupTools.name, what: 'message' });
                setGroupTools(null);
              }}
              onNotes={() => {
                setGroupModal({ name: groupTools.name, what: 'notes' });
                setGroupTools(null);
              }}
            />
          )}
          {groupMenu && (
            <GroupMenu
              s={groupMenu.s}
              x={groupMenu.x}
              y={groupMenu.y}
              groups={groupNames}
              onCheckError={prefs?.crossCheck && groupMenu.s.managed && !groupMenu.s.reviewerOf && groupMenu.s.team?.role !== 'worker' && !(groupMenu.s.openedBy && !groupMenu.s.openedBy.byUser) ? setToast : undefined}
              onClose={() => setGroupMenu(null)}
              onNewFrom={
                groupMenu.s.managed
                  ? () => {
                      setNewFrom(groupMenu.s);
                      setGroupMenu(null);
                    }
                  : undefined
              }
              onMark={(mark) => {
                void hub.markChat(groupMenu.s.id, mark).catch(() => {});
                setGroupMenu(null);
              }}
              onSelect={() => {
                lastPick.current = groupMenu.s.id;
                setPicks(new Set([...pickedIds, groupMenu.s.id]));
                setGroupMenu(null);
              }}
              onMove={
                groupMenu.s.managed && !groupMenu.s.team && !groupMenu.s.reviewerOf && !groupMenu.s.role?.readOnly && !(groupMenu.s.openedBy && !groupMenu.s.openedBy.byUser)
                  ? () => {
                      setMoveTo(undefined);
                      setMoveChat(groupMenu.s);
                      setGroupMenu(null);
                    }
                  : undefined
              }
              onPick={(g) => {
                void hub.setGroup([groupMenu.s.id], g);
                if (g && collapsedSaved.has(g)) updatePrefs({ collapsedGroups: [...collapsedSaved].filter((n) => n !== g) });
                setGroupMenu(null);
              }}
              onStop={() => {
                void hub.kill(groupMenu.s.id).catch(() => {});
                setGroupMenu(null);
              }}
              onRemove={() => {
                void hub.remove(groupMenu.s.id).catch(() => {});
                setGroupMenu(null);
              }}
              onDelete={
                groupMenu.s.claudeSessionId
                  ? () => {
                      const s = groupMenu.s;
                      setDeleting({ sessionId: s.claudeSessionId, agent: s.agent, title: displayName(s), open: s.alive, working: s.alive && s.status === 'working' });
                      setGroupMenu(null);
                    }
                  : undefined
              }
            />
          )}
          {deleting && <DeleteConversationModal target={deleting} onClose={() => setDeleting(null)} />}
          {deletingMany && <DeleteManyModal items={deletingMany} onClose={() => setDeletingMany(null)} onDeleted={() => setPicks(null)} />}
          {newFrom && <NewFromModal from={newFrom} onClose={() => setNewFrom(null)} onOpened={(id) => select(id)} />}
          {moveChat && <MoveProjectModal key={moveChat.id + JSON.stringify(moveTo ?? {})} chat={moveChat} scratch={inScratch(moveChat)} initial={moveTo} onClose={() => setMoveChat(null)} onMoved={(id) => select(id)} />}
          <StatusFooter hooks={hooks} onSettings={() => setModal('settings')} />
        </aside>
        <SideResizer />

        <main className="main">
          {remote && <RemoteChatPane key={remote.peerId + remote.id} chat={currentRemote} top={wrapsHere} onClose={() => setRemote(null)} />}
          {selected && (
            <SessionHeader
              s={selected}
              others={active.filter((x) => x.id !== selected.id)}
              splitOptions={splitOptions}
              splitOn={gridOn}
              splitFull={gridOn && panes.length >= MAX_PANES}
              onSplit={(id) => {
                addToView(id);
                focusTerminalSoon();
              }}
              onSplitAll={() => {
                showAll();
                focusTerminalSoon();
              }}
              onUnsplit={() => {
                setView([]);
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
              onPrompt={selected.managed && selected.alive ? (p) => typeInto(selected.id, p.text, p.send) : undefined}
              onManagePrompts={managePrompts}
              onNewWindow={
                selected.managed && !selectedElsewhere
                  ? () => {
                      // The whole app once more, on the other screen: its own list, this chat shown first.
                      void hub.windowOpen('app', [selected.id]).catch((e) => setToast(errorText(e)));
                    }
                  : undefined
              }
              onOtherAgent={
                selected.managed && !selected.team && !selected.syncedFrom && !chats.some((c) => c.members.includes(selected.id))
                  ? (agent: AgentKind) =>
                      void hub
                        .chatJoin(selected.id, agent, sizeRef.current)
                        .then((id) => {
                          addView([selected.id, id]);
                          setSelectedId(id);
                        })
                        .catch((e) => setToast(errorText(e)))
                  : undefined
              }
            />
          )}
          {selected &&
            (() => {
              const c = chats.find((x) => x.members.includes(selected.id));
              return c ? (
                <SharedChatBar
                  // One for each chat: a message for one is never sent from another.
                  key={c.id + selected.id}
                  chat={c}
                  s={selected}
                  sessions={sessions}
                  onSideBySide={(ids) => addView(ids)}
                  onSelect={(id) => setSelectedId(id)}
                  onError={setToast}
                  onJoin={(agent) =>
                    hub
                      .chatJoin(selected.id, agent, sizeRef.current)
                      .then((id) => {
                        addView([...c.members, id]);
                        return true;
                      })
                      .catch((e) => {
                        setToast(errorText(e));
                        return false;
                      })
                  }
                />
              ) : null;
            })()}
          {selected?.managed && selected.role && <RoleBar s={selected} />}
          {selected?.managed && <OwnLlmBar s={selected} />}
          {selected?.managed && <CrossCheckBar s={selected} checks={crossChecks} sessions={sessions} onSelect={(id) => setSelectedId(id)} onError={setToast} />}
          {selected?.team?.role === 'manager' &&
            (() => {
              const t = teams.find((x) => x.id === selected.team!.id);
              return t ? <TeamBar team={t} workers={sessions.filter((s) => s.team?.id === t.id && s.team.role === 'worker').length} onAuto={() => setAutoTeam(t.id)} onWrap={() => setWrapTeam(t.id)} onPlan={() => setPlanTeam(t.id)} onReview={() => setReviewOne(t.managerId)} onError={setToast} /> : null;
            })()}
          {!secondary && <ShareAccountsBar onError={setToast} />}
          {!secondary && <MissedTasksBar onError={setToast} />}
          {!remote && wrapsHere}
          {restoreItems.length > 0 && (
            <div className="restore-bar">
              <span>
                {restoreItems.length === 1
                  ? `"${displayName(restoreItems[0])}" was open when iAgentHub closed.`
                  : `${restoreItems.length} instances were open when iAgentHub closed.`}
                {restoreBusy > 0 &&
                  (restoreItems.length === 1
                    ? ' It was in the middle of its work.'
                    : ` ${restoreBusy} ${restoreBusy === 1 ? 'was' : 'were'} in the middle of ${restoreBusy === 1 ? 'its' : 'their'} work.`)}
              </span>
              <button
                className="btn small primary"
                onClick={() => {
                  setRestore([]);
                  void hub.restoreAll(sizeRef.current.cols, sizeRef.current.rows, prefs?.restoreContinue !== false).catch((e) => setToast(errorText(e)));
                }}
              >
                Reopen {restoreItems.length === 1 ? 'it' : 'all'}
                {restoreBusy > 0 && prefs?.restoreContinue !== false ? ' and continue' : ''}
              </button>
              {restoreBusy > 0 && prefs?.restoreContinue !== false && (
                <button
                  className="btn small ghost"
                  title="Opens them without telling them to go on with their work"
                  onClick={() => {
                    setRestore([]);
                    void hub.restoreAll(sizeRef.current.cols, sizeRef.current.rows, false).catch((e) => setToast(errorText(e)));
                  }}
                >
                  Only reopen
                </button>
              )}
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
          {gridOn && (
            <GridBar
              panes={panes}
              mode={gridMode}
              onMode={changeGridMode}
              onSendAll={sendToAll}
              onSingle={() => setView([])}
              onReview={() => setModal('review')}
              promptMenu={
                <PromptMenu
                  label="Prompt to all"
                  onManage={managePrompts}
                  onPick={(p) => {
                    for (const x of panes) if (x.alive) typeInto(x.id, p.text, p.send);
                  }}
                />
              }
            />
          )}
          <div className="work">
          <div className={`stage ${gridOn ? 'grid' : ''} ${mics ? 'has-mic' : ''}`}>
            {terminals.map((s) => {
              const i = gridOn ? panes.findIndex((p) => p.id === s.id) : -1;
              return (
                <TerminalPane
                  key={s.id}
                  id={s.id}
                  visible={i >= 0 || s.id === selectedId}
                  focused={s.id === selectedId}
                  box={i >= 0 ? (mics ? { ...boxes[i].term, width: `calc(${boxes[i].term.width} - 38px)` } : boxes[i].term) : undefined}
                  fontSize={fontSize}
                  gpu={prefs?.terminalGpu !== false}
                  onFocus={() => gridOn && i >= 0 && s.id !== selectedId && setSelectedId(s.id)}
                  onOpenPath={(p) => void openFromTerminal(s, p)}
                  onAttach={(p) => showAttached(s.id, p)}
                  onSize={(cols, rows) => {
                    if (s.id === selectedId) sizeRef.current = { cols, rows };
                  }}
                />
              );
            })}
            {mics &&
              !remote &&
              terminals.map((s) => {
                const i = gridOn ? panes.findIndex((p) => p.id === s.id) : -1;
                if (!s.alive || (gridOn ? i < 0 : s.id !== selectedId)) return null;
                return (
                  <div key={`m-${s.id}`} className="term-mic-place" style={i >= 0 ? boxes[i].term : undefined}>
                    <TermMic id={s.id} name={displayName(s)} hotkey={dictation!.hotkey} onPress={() => s.id !== selectedId && setSelectedId(s.id)} />
                  </div>
                );
              })}
            {gridOn &&
              panes.map((p, i) => (
                <CellHead
                  key={p.id}
                  s={p}
                  style={boxes[i].head}
                  focused={p.id === selectedId}
                  onFocus={() => p.id !== selectedId && setSelectedId(p.id)}
                  onMaximize={() => {
                    setView([]);
                    setSelectedId(p.id);
                    focusTerminalSoon();
                  }}
                  onRemove={() => removeFromView(p.id)}
                  onContinue={() => void resumeSelected(p)}
                />
              ))}
            {gridOn && panes.map((p, i) => <div key={`f-${p.id}`} className={`cell-frame ${p.id === selectedId ? 'focused' : ''} s-${p.status}`} style={boxes[i].cell} aria-hidden="true" />)}
            {showInfo && <InfoPanel s={selected} onResume={() => void resumeSelected(selected)} />}
            {selected && selectedElsewhere && (
              <div className="elsewhere">
                <div className="elsewhere-card">
                  <svg width="34" height="34" viewBox="0 0 34 34" aria-hidden="true">
                    <rect x="2.5" y="6.5" width="19" height="15" rx="2" fill="none" stroke="currentColor" strokeWidth="1.4" opacity="0.55" />
                    <rect x="12.5" y="12.5" width="19" height="15" rx="2" fill="none" stroke="currentColor" strokeWidth="1.6" />
                    <path d="M17 20h10M23.5 16.5 27 20l-3.5 3.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
                  </svg>
                  <h3>{displayName(selected)} is in another window</h3>
                  <p>Its terminal is shown there, so both keep their size. You can bring it back here at any time.</p>
                  <div className="elsewhere-actions">
                    <button className="btn small primary" onClick={() => void hub.windowShowChat(selected.id)}>
                      Show that window
                    </button>
                    <button className="btn small ghost" onClick={() => void hub.windowBringBack(selected.id).then(focusTerminalSoon)}>
                      Bring it back here
                    </button>
                  </div>
                </div>
              </div>
            )}
            {selected && selected.managed && selected.ranThisRun && !selected.alive && !gridOn && !selectedElsewhere && (
              <div className="ended-bar">
                <span>This instance is closed. The conversation is saved.</span>
                <button className="btn small primary" onClick={() => void resumeSelected(selected)}>
                  Continue
                </button>
              </div>
            )}
            {!selected && <EmptyState onNew={() => openNew()} onHistory={() => setModal('history')} />}
          </div>
          {selected && openPath && mediaKind(openPath) && (
            <MediaPane key={selected.id + openPath} path={openPath} agent={AGENT_LABEL[asAgent(selected.agent)]} onAsk={askClaude} onClose={closeFile} />
          )}
          {selected && openPath && !mediaKind(openPath) && (
            <EditorPane key={selected.id + openPath} sessionId={selected.id} path={openPath} fontSize={fontSize} onAsk={askClaude} onClose={closeFile} />
          )}
          {selected && filesOn && gitFolder && (
            <FilesPanel s={selected} folder={gitFolder} openPath={openPath} onOpen={openFile} onClose={() => setFilesOn(false)} />
          )}
          </div>
        </main>
      </div>

      <ChatPlaceDialog />
      {takeOverPick && <TakeOverPick data={takeOverPick} />}
      {takeOverReport && (
        <TakeOverReport
          data={takeOverReport}
          // What waits to start here is offered again at the next start, unless the user says no.
          onClose={() => setTakeOverReport(null)}
          forget={() => {
            setTakeOverReport(null);
            void hub.takeOverForget();
          }}
          restart={async (id) => {
            if (!(await placeFirst(id, setToast))) throw new Error('No folder was chosen.');
            await hub.takeOverAgain(id, sizeRef.current.cols, sizeRef.current.rows);
          }}
          teamOf={(id) => sessions.find((s) => s.id === id)?.team?.id}
          openDevices={() => {
            setTakeOverReport(null);
            setSettingsSection('devices');
            setModal('settings');
          }}
        />
      )}

      {toast && (
        <div className="toast" role="status">
          {toast}
        </div>
      )}

      {paletteOn && (
        <Palette
          commands={commands()}
          onClose={() => {
            setPaletteOn(false);
            focusTerminalSoon();
          }}
        />
      )}
      {groupModal?.what === 'message' && (
        <GroupMessageModal
          name={groupModal.name}
          items={userGroups.find((g) => g.name === groupModal.name)?.items ?? []}
          onClose={() => {
            setGroupModal(null);
            focusTerminalSoon();
          }}
        />
      )}
      {groupModal?.what === 'notes' && (
        <GroupNotesModal
          name={groupModal.name}
          info={groupInfo[groupModal.name] ?? NO_INFO}
          onInfo={(p) => changeGroupInfo(groupModal.name, p)}
          onClose={() => {
            setGroupModal(null);
            focusTerminalSoon();
          }}
        />
      )}
      {(modal === 'board' || modal === 'overview' || modal === 'daily') &&
        (() => {
          const close = () => {
            setModal(null);
            focusTerminalSoon();
          };
          const go = (id: string) => {
            setModal(null);
            // A chat moved to another window is shown there.
            if (detached[id] !== undefined) void hub.windowShowChat(id);
            else select(id);
          };
          if (modal === 'board') return <BoardModal sessions={sessions} root={root} onSelect={go} onClose={close} />;
          if (modal === 'overview')
            return (
              <OverviewModal
                sessions={sessions}
                teams={teams}
                intro={prefs?.overviewIntro !== false}
                onSelect={go}
                onClose={close}
                onPopOut={() => {
                  close();
                  void hub.windowOpen('wall').catch((e) => setToast(errorText(e)));
                }}
              />
            );
          return <DailyModal tab={dailyTab} onSelect={go} onClose={close} />;
        })()}
      {modal === 'new' && (
        <NewSessionModal
          sessions={sessions}
          initialCwd={newCwd}
          onClose={() => {
            setModal(null);
            focusTerminalSoon();
          }}
          onRemote={(peerId, id) => {
            setModal(null);
            setSideView('instances');
            setQuery('');
            setRemote({ peerId, id });
          }}
          onCreate={async (o) => {
            const id = await hub.create({ ...o, ...sizeRef.current });
            if (newGroup) await hub.setGroup([id], newGroup).catch(() => {});
            setModal(null);
            select(id);
          }}
        />
      )}
      {modal === 'review' && panes.length > 0 && (
        <ReviewModal
          panes={panes}
          onClose={() => {
            setModal(null);
            focusTerminalSoon();
          }}
          onAsk={(id, text) => typeInto(id, text, true)}
        />
      )}
      {wrapTeam &&
        (() => {
          const t = teams.find((x) => x.id === wrapTeam);
          return t ? <WrapUpModal team={t} onClose={() => setWrapTeam(null)} /> : null;
        })()}
      {planTeam &&
        (() => {
          const t = teams.find((x) => x.id === planTeam);
          if (!t) return null;
          return (
            <TeamPlanModal
              team={t}
              size={sizeRef.current}
              onClose={() => {
                setPlanTeam(null);
                focusTerminalSoon();
              }}
              onStarted={(ids) => {
                setPlanTeam(null);
                addView([t.managerId, ...ids]);
                focusTerminalSoon();
              }}
            />
          );
        })()}
      {autoTeam &&
        (() => {
          const t = teams.find((x) => x.id === autoTeam);
          return t ? <AutoModal team={t} onClose={() => { setAutoTeam(null); focusTerminalSoon(); }} /> : null;
        })()}
      {reviewOne &&
        (() => {
          const m = sessions.find((x) => x.id === reviewOne);
          if (!m) return null;
          return (
            <ReviewModal
              panes={[m]}
              onClose={() => {
                setReviewOne(null);
                focusTerminalSoon();
              }}
              onAsk={(id, text) => typeInto(id, text, true)}
            />
          );
        })()}
      {modal === 'team' && (
        <TeamModal
          onStartManaged={async (o) => {
            const id = await hub.teamCreate({ ...o, ...sizeRef.current });
            setModal(null);
            setSelectedId(id);
            focusTerminalSoon();
          }}
          initialCwd={selected?.cwd}
          onClose={() => {
            setModal(null);
            focusTerminalSoon();
          }}
          onStart={async (o) => {
            const ids: string[] = [];
            for (const [i, m] of o.members.entries()) {
              ids.push(
                await hub.create({
                  cwd: o.cwd,
                  agent: m.agent,
                  prompt: m.task,
                  name: o.name ? `${o.name} ${i + 1}` : undefined,
                  worktree: o.worktree,
                  ...sizeRef.current,
                }),
              );
            }
            setModal(null);
            setSelectedId(ids[0]);
            if (ids.length >= 2) addView(ids);
            focusTerminalSoon();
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
            if (!(await continueHere(item.agent ?? 'claude', item.sessionId, setToast))) return;
            const id = await hub.resume({ agent: item.agent, claudeSessionId: item.sessionId, cwd: item.cwd, ...sizeRef.current });
            const ext = sessions.find((s) => !s.managed && s.claudeSessionId === item.sessionId);
            if (ext) await hub.remove(ext.id);
            setModal(null);
            select(id);
          }}
        />
      )}
      {modal === 'automation' && prefs && (
        <AutomationModal
          tab={autoTab}
          prefs={prefs}
          onRemote={(peerId, id) => setRemote({ peerId, id })}
          onClose={() => {
            setModal(null);
            focusTerminalSoon();
          }}
        />
      )}
      {modal === 'settings' && prefs && (
        <SettingsModal
          onRemote={(peerId, id) => setRemote({ peerId, id })}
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
      {accessOpen && (
        <AccessPrompt
          key={pendingAccess[0].id}
          req={pendingAccess[0]}
          more={pendingAccess.length - 1}
          onDone={setAccessState}
          onLater={() => setLaterIds(pendingAccess.map((p) => p.id))}
        />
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
