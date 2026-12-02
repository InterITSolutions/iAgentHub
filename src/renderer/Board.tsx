import { useMemo, useState } from 'react';
import type { HubSession } from '../shared/types';
import { AgentBadge } from './Agents';
import { Modal } from './Modals';
import { displayName, firstLine, projectOf, statusLine, timeAgo } from './util';
import './board.css';

const CLOSED_SHOWN = 20;

const COLUMNS: { id: string; title: string; has: (s: HubSession) => boolean }[] = [
  { id: 'working', title: 'Working', has: (s) => s.alive && (s.status === 'working' || s.status === 'starting') },
  { id: 'waiting', title: 'Needs you', has: (s) => s.alive && (s.status === 'waiting' || s.status === 'error') },
  { id: 'idle', title: 'Ready', has: (s) => s.alive && s.status === 'idle' },
  { id: 'ended', title: 'Closed', has: (s) => !s.alive || s.status === 'ended' },
];

/** All instances by what they are doing. */
export function BoardModal({ sessions, root, onSelect, onClose }: { sessions: HubSession[]; root?: string; onSelect: (id: string) => void; onClose: () => void }) {
  const [query, setQuery] = useState('');
  const [group, setGroup] = useState('');
  const mine = useMemo(() => sessions.filter((s) => s.managed), [sessions]);
  const groups = useMemo(() => [...new Set(mine.map((s) => s.group).filter((g): g is string => !!g))].sort((a, b) => a.localeCompare(b)), [mine]);
  const q = query.trim().toLowerCase();
  const seen = mine.filter(
    (s) => (!group || s.group === group) && (!q || [displayName(s), s.cwd, s.gitBranch, s.group, s.lastPrompt].filter(Boolean).join('\n').toLowerCase().includes(q)),
  );
  return (
    <Modal title="Board" onClose={onClose} className="board-modal">
      <div className="board-bar">
        <input className="search" autoFocus value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search" aria-label="Search" spellCheck={false} />
        {groups.length > 0 && (
          <select value={group} onChange={(e) => setGroup(e.target.value)} aria-label="Group">
            <option value="">All groups</option>
            {groups.map((g) => (
              <option key={g}>{g}</option>
            ))}
          </select>
        )}
      </div>
      <div className="board">
        {COLUMNS.map((c) => {
          const all = seen.filter(c.has).sort((a, b) => (c.id === 'ended' ? b.updatedAt - a.updatedAt : a.statusSince - b.statusSince));
          const list = c.id === 'ended' ? all.slice(0, CLOSED_SHOWN) : all;
          return (
            <section key={c.id} className={`board-col s-${c.id}`} aria-label={c.title}>
              <h3>
                <i className="signal-dot" />
                {c.title} <span className="count">{all.length}</span>
              </h3>
              <div className="board-list">
                {list.map((s) => (
                  <button key={s.id} className="board-card" onClick={() => onSelect(s.id)}>
                    <span className="board-top">
                      <AgentBadge agent={s.agent} compact />
                      <b className="truncate">{displayName(s)}</b>
                      <small title="In this state for">{timeAgo(s.statusSince)}</small>
                    </span>
                    <span className="board-where truncate">
                      {projectOf(s.cwd, root).name}
                      {s.gitBranch ? `, ${s.gitBranch}` : ''}
                      {s.group ? `, ${s.group}` : ''}
                    </span>
                    <span className="board-what">{firstLine(c.id === 'ended' || (c.id === 'idle' && s.lastAssistant) ? s.lastAssistant || s.lastPrompt : statusLine(s), 140)}</span>
                  </button>
                ))}
                {!list.length && <p className="muted small">Nothing here.</p>}
                {all.length > list.length && <p className="muted small">The last {CLOSED_SHOWN} of {all.length}.</p>}
              </div>
            </section>
          );
        })}
      </div>
    </Modal>
  );
}
