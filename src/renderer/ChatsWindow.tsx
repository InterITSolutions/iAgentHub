import { useEffect, useMemo, useRef, useState } from 'react';
import type { HubSession } from '../shared/types';
import { AgentBadge } from './Agents';
import { errorText, hub, isMac } from './api';
import { ChatPlaceDialog, continueHere } from './ChatPlace';
import { CellHead, gridBoxes, MAX_PANES, type GridMode } from './Grid';
import { focusTerminalSoon, TerminalPane } from './TerminalPane';
import { displayName } from './util';
import './windows.css';

const MODES: { mode: GridMode; label: string }[] = [
  { mode: 'grid', label: 'Grid' },
  { mode: 'columns', label: 'Columns' },
  { mode: 'rows', label: 'Rows' },
];

/**
 * A window with chats moved out of the main one, to put them on another screen. Each chat is in one window at a
 * time: its terminal is shown here only, at this window's size.
 */
export function ChatsWindow() {
  const [sessions, setSessions] = useState<HubSession[]>([]);
  const [wid, setWid] = useState(0);
  const [ids, setIds] = useState<string[]>([]);
  const [focusedId, setFocusedId] = useState<string | null>(null);
  /** One chat shown alone in this window (the others stay here). */
  const [solo, setSolo] = useState<string | null>(null);
  const [menu, setMenu] = useState(false);
  const [toast, setToast] = useState('');
  const [mode, setModeState] = useState<GridMode>(() => {
    const m = localStorage.getItem('iagenthub.windowGridMode');
    return m === 'columns' || m === 'rows' ? m : 'grid';
  });
  const widRef = useRef(0);

  useEffect(() => {
    void hub.list().then(setSessions);
    void hub.windowInfo().then((w) => {
      widRef.current = w.wid;
      setWid(w.wid);
      setIds(w.ids);
      setFocusedId(w.ids[0] ?? null);
    });
    const offs = [
      hub.onSessions(setSessions),
      hub.onDetached((d) => {
        const mine = Object.entries(d)
          .filter(([, w]) => w === widRef.current)
          .map(([id]) => id);
        setIds((old) => [...old.filter((id) => mine.includes(id)), ...mine.filter((id) => !old.includes(id))]);
      }),
      // A notification or another window asks to show one of its chats.
      hub.onSelect((id) => {
        setFocusedId(id);
        setSolo((s) => (s && s !== id ? null : s));
        focusTerminalSoon();
      }),
    ];
    return () => offs.forEach((o) => o());
  }, []);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(''), 6000);
    return () => clearTimeout(t);
  }, [toast]);

  const byId = useMemo(() => new Map(sessions.map((s) => [s.id, s])), [sessions]);
  const chats = ids.map((id) => byId.get(id)).filter((s): s is HubSession => !!s);
  const shown = solo && chats.some((c) => c.id === solo) ? chats.filter((c) => c.id === solo) : chats;
  const focused = shown.find((c) => c.id === focusedId) ?? shown[0];
  const boxes = useMemo(() => gridBoxes(Math.max(1, shown.length), mode), [shown.length, mode]);
  const working = chats.filter((c) => c.status === 'working').length;
  const waiting = chats.filter((c) => c.status === 'waiting' || c.status === 'error').length;

  useEffect(() => {
    document.title = chats.length === 1 ? `${displayName(chats[0])} · iAgentHub` : `${chats.length} chats · iAgentHub`;
  }, [chats]);

  const setMode = (m: GridMode) => {
    setModeState(m);
    localStorage.setItem('iagenthub.windowGridMode', m);
  };
  const wrap = (p: Promise<unknown>) => void p.catch((e) => setToast(errorText(e)));
  // Chats that could come here: open ones of the main window or of another window.
  const addable = sessions.filter((s) => s.managed && s.ranThisRun && s.alive && !ids.includes(s.id));
  const add = (id: string) => {
    setMenu(false);
    if (ids.length >= MAX_PANES) return setToast(`A window shows up to ${MAX_PANES} chats.`);
    setFocusedId(id);
    setSolo(null);
    wrap(hub.windowSetChats([...ids, id]));
    focusTerminalSoon();
  };

  return (
    <div className={`cw${isMac ? ' mac' : ''}`}>
      <header className="cw-bar">
        <span className="cw-brand">iAgentHub</span>
        <span className="cw-sum">
          {chats.length === 1 ? '1 chat' : `${chats.length} chats`}
          {working > 0 && <em className="working"> · {working} at work</em>}
          {waiting > 0 && <em className="waiting"> · {waiting} need you</em>}
        </span>
        <span className="cw-gap" />
        {shown.length >= 2 && (
          <div className="cw-seg" role="group" aria-label="Layout">
            {MODES.map((m) => (
              <button key={m.mode} type="button" className={mode === m.mode ? 'on' : ''} onClick={() => setMode(m.mode)}>
                {m.label}
              </button>
            ))}
          </div>
        )}
        {solo && chats.length > 1 && (
          <button type="button" className="cw-btn" onClick={() => setSolo(null)}>
            Show all {chats.length}
          </button>
        )}
        <span className="cw-add">
          <button type="button" className="cw-btn" onClick={() => setMenu((m) => !m)} aria-expanded={menu} disabled={!addable.length}>
            Add a chat
          </button>
          {menu && (
            <div className="cw-menu" role="menu" onMouseLeave={() => setMenu(false)}>
              {addable.map((s) => (
                <button key={s.id} type="button" role="menuitem" className={`cw-item s-${s.status}`} onClick={() => add(s.id)}>
                  <AgentBadge agent={s.agent} compact reason={s.autoReason} />
                  <span className="truncate">{displayName(s)}</span>
                </button>
              ))}
            </div>
          )}
        </span>
        <button type="button" className="cw-btn" onClick={() => wrap(hub.windowOpen('wall'))} title="The overview in its own window">
          Overview
        </button>
        <button
          type="button"
          className="cw-btn"
          onClick={() => wrap(hub.windowSetChats([]))}
          title="All chats of this window go back to the main window, and this window closes"
        >
          All back to main window
        </button>
      </header>

      <div className="cw-body">
        <div className="stage grid">
          {chats.map((s) => {
            const i = shown.findIndex((x) => x.id === s.id);
            return (
              <TerminalPane
                key={s.id}
                id={s.id}
                visible={i >= 0}
                focused={s.id === focused?.id}
                box={i >= 0 ? boxes[i].term : undefined}
                fontSize={13}
                onFocus={() => s.id !== focusedId && setFocusedId(s.id)}
                onSize={() => {}}
              />
            );
          })}
          {shown.map((s, i) => (
            <CellHead
              key={s.id}
              s={s}
              style={boxes[i].head}
              focused={s.id === focused?.id}
              onFocus={() => s.id !== focusedId && setFocusedId(s.id)}
              onMaximize={() => {
                setSolo((x) => (x === s.id || chats.length < 2 ? null : s.id));
                setFocusedId(s.id);
                focusTerminalSoon();
              }}
              onRemove={() => wrap(hub.windowBringBack(s.id))}
              removeLabel="Back to the main window (it keeps running)"
              onContinue={() => wrap(continueHere(s.agent ?? 'claude', s.claudeSessionId, setToast, s.openOn).then((ok) => (ok ? hub.restart(s.id, 120, 34) : undefined)))}
            />
          ))}
          {shown.map((s, i) => (
            <div key={`f-${s.id}`} className={`cell-frame ${s.id === focused?.id ? 'focused' : ''} s-${s.status}`} style={boxes[i].cell} aria-hidden="true" />
          ))}
          {!chats.length && wid > 0 && (
            <div className="elsewhere">
              <div className="elsewhere-card">
                <h3>No chats here</h3>
                <p>Add one, or move one here from the main window with New window.</p>
              </div>
            </div>
          )}
        </div>
      </div>
      <ChatPlaceDialog />
      {toast && (
        <div className="toast" role="status">
          {toast}
        </div>
      )}
    </div>
  );
}
