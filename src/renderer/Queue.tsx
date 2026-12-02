import { useEffect, useRef, useState } from 'react';
import type { HubSession } from '../shared/types';
import { errorText, hub } from './api';
import { Toggle } from './ui';
import { displayName } from './util';

export function clock(t: number): string {
  const d = new Date(t);
  const hm = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  return d.toDateString() === new Date().toDateString() ? hm : `${d.toLocaleDateString([], { weekday: 'short' })} ${hm}`;
}

/** The Queue button: messages sent one after the other whenever the instance is ready, or to another one when this one is. */
export function QueueMenu({ s, others, onError }: { s: HubSession; others: HubSession[]; onError: (m: string) => void }) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState('');
  const [to, setTo] = useState('');
  const [withAnswer, setWithAnswer] = useState(true);
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!open) return;
    const off = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    const key = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    window.addEventListener('mousedown', off, true);
    window.addEventListener('keydown', key, true);
    return () => {
      window.removeEventListener('mousedown', off, true);
      window.removeEventListener('keydown', key, true);
    };
  }, [open]);
  useEffect(() => setTo(''), [s.id]);
  const queue = s.queue ?? [];
  const act = (p: Promise<unknown>) => void p.catch((e) => onError(errorText(e)));
  const target = others.find((x) => x.id === to);
  const add = () => {
    if (!text.trim()) return;
    void hub
      .queueAdd(s.id, { text, to: target?.id, withAnswer })
      .then(() => setText(''))
      .catch((e) => onError(errorText(e)));
  };
  return (
    <span className="split-wrap" ref={ref}>
      <button className={`btn small ghost ${open ? 'on' : ''} ${queue.length && s.queuePaused ? 'queue-held' : ''}`} onClick={() => setOpen((o) => !o)} aria-expanded={open} title="Messages it gets one after the other, whenever it is ready">
        Queue{queue.length ? ` ${queue.length}` : ''}
      </button>
      {open && (
        <div className="split-menu queue-menu" role="dialog" aria-label="Queue">
          {queue.length === 0 && <p className="set-desc">Write what comes next. Each message is sent when {displayName(s)} is ready.</p>}
          {queue.map((q, i) => {
            const t = q.to ? others.find((x) => x.id === q.to) : undefined;
            return (
              <div key={q.id} className="queue-item">
                <span className="queue-n">{i + 1}</span>
                <span className="queue-text" title={q.text}>
                  {q.to && <b>{t ? `To ${displayName(t)}: ` : 'To a closed instance: '}</b>}
                  {q.from && <b>From {q.from}: </b>}
                  {q.text.split('\n')[0].slice(0, 160)}
                </span>
                <button className="icon-btn subtle" onClick={() => act(hub.queueRemove(s.id, q.id))} title="Remove" aria-label="Remove this message">
                  <svg width="10" height="10" viewBox="0 0 12 12"><path d="M2.5 2.5l7 7M9.5 2.5l-7 7" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" /></svg>
                </button>
              </div>
            );
          })}
          {queue.length > 0 && s.queueNote && <p className="set-desc queue-note">{s.queueNote}</p>}
          {queue.length > 0 && (
            <button className="btn small" onClick={() => act(hub.queuePause(s.id, !s.queuePaused))}>
              {s.queuePaused ? 'Resume' : 'Pause'}
            </button>
          )}
          <textarea
            rows={3}
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
                e.preventDefault();
                add();
              }
            }}
            placeholder="Next message"
            aria-label="Next message"
          />
          {others.length > 0 && (
            <label className="queue-to">
              <span>When it is ready, send to</span>
              <select value={target ? to : ''} onChange={(e) => setTo(e.target.value)}>
                <option value="">this instance</option>
                {others.map((o) => (
                  <option key={o.id} value={o.id}>
                    {displayName(o)}
                  </option>
                ))}
              </select>
            </label>
          )}
          {target && (
            <label className="check queue-check">
              <input type="checkbox" checked={withAnswer} onChange={(e) => setWithAnswer(e.target.checked)} />
              <span>With the last answer of this instance</span>
            </label>
          )}
          <div className="queue-actions">
            <button className="btn small primary" disabled={!text.trim()} onClick={add}>
              Add to queue
            </button>
          </div>
          <div className="queue-auto">
            <span>
              Continue by itself when a usage limit is over
              {s.limit && <small>{s.limit.until ? `Limit over at ${clock(s.limit.until)}` : 'It is not known when this limit is over, so it does not continue by itself.'}</small>}
            </span>
            <Toggle checked={!!s.autoContinue} onChange={(v) => act(hub.autoContinue(s.id, v))} label="Continue by itself when a usage limit is over" />
          </div>
        </div>
      )}
    </span>
  );
}
