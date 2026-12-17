import { useEffect, useState } from 'react';
import type { HubSession, SubAgentInfo } from '../shared/types';
import './subagents.css';

/** A clock that ticks only while something runs. */
function useTick(on: boolean, ms = 1000) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!on) return;
    const t = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(t);
  }, [on, ms]);
  return now;
}

const took = (from: number, to: number) => {
  const s = Math.max(0, Math.round((to - from) / 1000));
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60);
  return m < 60 ? `${m} min ${s % 60 ? `${s % 60} s` : ''}`.trim() : `${Math.floor(m / 60)} h ${m % 60} min`;
};

const label = (x: SubAgentInfo) => x.task || x.prompt?.split('\n')[0] || 'Working on a part of the task';
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
/** Done ones stay in view this long after the last one ended. */
const FRESH_MS = 10 * 60_000;

/**
 * Under a chat in the list: the helpers it runs now, one line each, and the finished ones folded into one line.
 * Not a chat row: smaller, set in, with a mark of its own.
 */
export function SubAgentStrip({ s, selected, onOpen }: { s: HubSession; selected: boolean; onOpen: () => void }) {
  const all = s.subagents ?? [];
  const running = all.filter((x) => x.status === 'running');
  const done = all.filter((x) => x.status !== 'running');
  const now = useTick(running.length > 0);
  const lastEnd = Math.max(0, ...done.map((x) => x.endedAt ?? 0));
  const showDone = done.length > 0 && (running.length > 0 || selected || Date.now() - lastEnd < FRESH_MS);
  if (!running.length && !showDone) return null;
  const shown = running.slice(0, 3);
  return (
    <div className="sa-strip" onClick={onOpen} role="button" tabIndex={-1} title="Sub-agents: helpers this chat runs inside its own conversation. Details above its terminal.">
      {shown.map((x) => (
        <div key={x.id} className="sa-line running">
          <span className="sa-spin" aria-hidden="true" />
          {x.kind && <span className="sa-kind">{x.kind}</span>}
          <span className="sa-task">{label(x)}</span>
          <span className="sa-time">{took(x.startedAt, now)}</span>
        </div>
      ))}
      {running.length > shown.length && <div className="sa-line more">+{running.length - shown.length} more running</div>}
      {showDone && (
        <div className="sa-line folded">
          <span className="sa-check" aria-hidden="true">✓</span>
          <span className="sa-task">
            {plural(done.length, 'sub-agent', 'sub-agents')} {done.some((x) => x.status === 'stopped') ? 'ended' : 'done'}
          </span>
        </div>
      )}
    </div>
  );
}

/** Above a chat's terminal: each helper, what it was asked, what it does or answered. */
export function SubAgentsPanel({ s }: { s: HubSession }) {
  const all = s.subagents ?? [];
  const running = all.filter((x) => x.status === 'running').length;
  const [open, setOpen] = useState(false);
  const [detail, setDetail] = useState<string | null>(null);
  const now = useTick(running > 0);
  useEffect(() => {
    if (running) setOpen(true);
  }, [running > 0]);
  if (!all.length) return null;
  const done = all.length - running;
  return (
    <div className={`sa-panel ${open ? 'open' : ''}`}>
      <button className="sa-head" onClick={() => setOpen((o) => !o)} aria-expanded={open}>
        <span className="sa-mark" aria-hidden="true" />
        Sub-agents
        <span className="sa-count">
          {running > 0 && <span className="sa-run-n">{running} running</span>}
          {running > 0 && done > 0 && ' · '}
          {done > 0 && `${done} finished`}
        </span>
        <span className="sa-caret" aria-hidden="true">{open ? '▾' : '▸'}</span>
      </button>
      {open && (
        <ul className="sa-list">
          {all.map((x) => (
            <li key={x.id} className={`sa-item ${x.status}`}>
              <button className="sa-item-top" onClick={() => setDetail((d) => (d === x.id ? null : x.id))} aria-expanded={detail === x.id}>
                {x.status === 'running' ? <span className="sa-spin" aria-hidden="true" /> : <span className="sa-check" aria-hidden="true">{x.status === 'done' ? '✓' : '■'}</span>}
                {x.kind && <span className="sa-kind">{x.kind}</span>}
                <span className="sa-task">{label(x)}</span>
                {x.background && <span className="sa-bg">in the background</span>}
                <span className="sa-time">
                  {x.status === 'running' ? took(x.startedAt, now) : x.endedAt ? `${x.status === 'stopped' ? 'ended' : 'took'} ${took(x.startedAt, x.endedAt)}` : ''}
                  {x.steps ? ` · ${plural(x.steps, 'step', 'steps')}` : ''}
                </span>
              </button>
              {x.status === 'running' && x.activity && <div className="sa-now">{x.activity}</div>}
              {detail === x.id && (
                <div className="sa-detail">
                  {x.prompt && (
                    <>
                      <div className="sa-detail-h">Asked</div>
                      <pre>{x.prompt}</pre>
                    </>
                  )}
                  <div className="sa-detail-h">{x.status === 'running' ? 'Answer' : 'Answered'}</div>
                  <pre>{x.result || (x.status === 'running' ? 'Still working.' : 'Its answer went to the chat.')}</pre>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
