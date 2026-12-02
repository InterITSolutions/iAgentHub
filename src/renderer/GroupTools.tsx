import { useEffect, useRef, useState } from 'react';
import type { GroupInfo, HubSession } from '../shared/types';
import { errorText, hub } from './api';
import { Modal } from './Modals';
import { displayName } from './util';
import './groups.css';

export const NO_INFO: GroupInfo = { notes: '', tasks: [] };
const COLOURS = ['Red', 'Orange', 'Yellow', 'Green', 'Teal', 'Blue', 'Purple', 'Pink'];

/** Right-click menu of a group. */
export function GroupToolsMenu({
  name,
  items,
  info,
  x,
  y,
  onClose,
  onInfo,
  onOpenAll,
  onMessage,
  onNotes,
}: {
  name: string;
  items: HubSession[];
  info: GroupInfo;
  x: number;
  y: number;
  onClose: () => void;
  onInfo: (patch: Partial<GroupInfo>) => void;
  onOpenAll: () => void;
  onMessage: () => void;
  onNotes: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [sure, setSure] = useState(false);
  useEffect(() => {
    const down = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && onClose();
    const key = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('mousedown', down);
    window.addEventListener('keydown', key);
    return () => {
      window.removeEventListener('mousedown', down);
      window.removeEventListener('keydown', key);
    };
  }, [onClose]);
  const closed = items.filter((s) => s.managed && !s.alive);
  const open = items.filter((s) => s.managed && s.alive);
  return (
    <div ref={ref} className="group-menu" style={{ left: Math.min(x, window.innerWidth - 250), top: Math.min(y, window.innerHeight - 210) }} role="menu">
      <div className="group-menu-title truncate">{name}</div>
      <button
        className="group-menu-item"
        role="menuitem"
        disabled={!closed.length}
        onClick={() => {
          if (closed.length > 5 && !sure) setSure(true);
          else onOpenAll();
        }}
      >
        {sure ? `Really open ${closed.length} instances?` : `Open all${closed.length ? ` (${closed.length})` : ''}`}
      </button>
      <button className="group-menu-item" role="menuitem" disabled={!open.length} onClick={onMessage}>
        Message to all{open.length ? ` (${open.length})` : ''}
      </button>
      <button className="group-menu-item" role="menuitem" onClick={onNotes}>
        Notes and tasks
      </button>
      <div className="group-colours" role="group" aria-label="Colour">
        <button className={`group-colour none ${info.colour ? '' : 'on'}`} title="No colour" aria-label="No colour" onClick={() => onInfo({ colour: undefined })} />
        {COLOURS.map((c, i) => (
          <button key={c} className={`group-colour gc-${i + 1} ${info.colour === i + 1 ? 'on' : ''}`} title={c} aria-label={c} onClick={() => onInfo({ colour: i + 1 })} />
        ))}
      </div>
    </div>
  );
}

export function GroupMessageModal({ name, items, onClose }: { name: string; items: HubSession[]; onClose: () => void }) {
  const open = items.filter((s) => s.managed && s.alive);
  const [text, setText] = useState('');
  const [off, setOff] = useState<string[]>([]);
  const [err, setErr] = useState('');
  const to = open.filter((s) => !off.includes(s.id));
  const send = async () => {
    if (!text.trim() || !to.length) return;
    try {
      for (const s of to) await hub.queueAdd(s.id, { text });
      onClose();
    } catch (e) {
      setErr(errorText(e));
    }
  };
  return (
    <Modal title={`Message to ${name}`} onClose={onClose}>
      <div className="form">
        <label className="field">
          <span>Message</span>
          <textarea
            autoFocus
            rows={4}
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) void send();
            }}
          />
        </label>
        <div className="field">
          <span>Goes to</span>
          {open.map((s) => (
            <label key={s.id} className="check">
              <input type="checkbox" checked={!off.includes(s.id)} onChange={(e) => setOff(e.target.checked ? off.filter((x) => x !== s.id) : [...off, s.id])} />
              <span>{displayName(s)}</span>
            </label>
          ))}
          <small className="muted">Each one gets it when it is ready; it waits in its queue until then.</small>
        </div>
        {err && <p className="form-error">{err}</p>}
        <div className="form-actions">
          <button className="btn ghost" onClick={onClose}>
            Cancel
          </button>
          <button className="btn primary" disabled={!text.trim() || !to.length} onClick={() => void send()}>
            Send to {to.length}
          </button>
        </div>
      </div>
    </Modal>
  );
}

export function GroupNotesModal({ name, info, onInfo, onClose }: { name: string; info: GroupInfo; onInfo: (patch: Partial<GroupInfo>) => void; onClose: () => void }) {
  const [notes, setNotes] = useState(info.notes);
  const [task, setTask] = useState('');
  // Saved shortly after typing stops, and when the window closes.
  const last = useRef(info.notes);
  const latest = useRef(notes);
  latest.current = notes;
  const saveRef = useRef(onInfo);
  saveRef.current = onInfo;
  const save = () => {
    if (latest.current === last.current) return;
    last.current = latest.current;
    saveRef.current({ notes: latest.current });
  };
  useEffect(() => {
    const t = setTimeout(save, 600);
    return () => clearTimeout(t);
  }, [notes]);
  useEffect(() => save, []);
  const add = () => {
    const t = task.trim();
    if (!t) return;
    onInfo({ tasks: [...info.tasks, { id: '', text: t, done: false }] });
    setTask('');
  };
  return (
    <Modal title={name} onClose={onClose}>
      <div className="form">
        <div className="field">
          <span>Tasks</span>
          {info.tasks.map((t) => (
            <div key={t.id} className={`group-task ${t.done ? 'done' : ''}`}>
              <label className="check">
                <input type="checkbox" checked={t.done} onChange={(e) => onInfo({ tasks: info.tasks.map((x) => (x.id === t.id ? { ...x, done: e.target.checked } : x)) })} />
                <span>{t.text}</span>
              </label>
              <button className="icon-btn subtle" title="Remove" aria-label={`Remove ${t.text}`} onClick={() => onInfo({ tasks: info.tasks.filter((x) => x.id !== t.id) })}>
                <svg width="10" height="10" viewBox="0 0 12 12"><path d="M2.5 2.5l7 7M9.5 2.5l-7 7" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" /></svg>
              </button>
            </div>
          ))}
          <div className="folder-row">
            <input value={task} onChange={(e) => setTask(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && add()} placeholder="New task" maxLength={500} aria-label="New task" />
            <button className="btn small" disabled={!task.trim()} onClick={add}>
              Add
            </button>
          </div>
        </div>
        <label className="field">
          <span>Notes</span>
          <textarea rows={10} value={notes} onChange={(e) => setNotes(e.target.value)} spellCheck={false} />
        </label>
      </div>
    </Modal>
  );
}
