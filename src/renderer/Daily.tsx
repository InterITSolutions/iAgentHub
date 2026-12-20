import { useEffect, useState } from 'react';
import { dayStart, localDay, moveDay } from '../shared/activityDate';
import type { Daily } from '../shared/types';
import { AgentBadge } from './Agents';
import { errorText, hub } from './api';
import { Modal } from './Modals';
import { StatsPanel } from './Stats';
import { statusLabelOf } from './util';
import './daily.css';

/** What was done on a day, by project. */
export function DailyModal({ onSelect, onClose, tab }: { onSelect: (id: string) => void; onClose: () => void; tab?: 'day' | 'stats' }) {
  const [view, setView] = useState<'day' | 'stats'>(tab ?? 'day');
  const [day, setDay] = useState(() => localDay(new Date()));
  const [data, setData] = useState<Daily | null>(null);
  const [err, setErr] = useState('');
  const [copied, setCopied] = useState(false);
  const today = localDay(new Date());
  useEffect(() => {
    let stale = false;
    setData(null);
    setErr('');
    setCopied(false);
    hub
      .daily(day)
      .then((d) => !stale && setData(d))
      .catch((e) => !stale && setErr(errorText(e)));
    return () => {
      stale = true;
    };
  }, [day]);
  const label = new Intl.DateTimeFormat('en-GB', { weekday: 'long', day: 'numeric', month: 'long' }).format(dayStart(day));
  const move = (n: number) => setDay(localDay(moveDay(dayStart(day), n)));
  return (
    <Modal title={view === 'stats' ? 'Statistics' : day === today ? 'Today' : 'Day'} onClose={onClose} wide className={`daily-modal ${view === 'stats' ? 'stats-view' : ''}`}>
      <div className="page-tabs" role="tablist" aria-label="Today and statistics">
        <button role="tab" aria-selected={view === 'day'} className={view === 'day' ? 'on' : ''} onClick={() => setView('day')}>
          Day by day
        </button>
        <button role="tab" aria-selected={view === 'stats'} className={view === 'stats' ? 'on' : ''} onClick={() => setView('stats')}>
          Statistics
        </button>
      </div>
      {view === 'stats' ? (
        <div className="daily daily-stats" role="tabpanel">
          <StatsPanel />
        </div>
      ) : (
      <>
      <div className="daily-bar">
        <button className="btn small ghost" onClick={() => move(-1)} aria-label="Previous day">
          ‹
        </button>
        <span>{label}</span>
        <button className="btn small ghost" onClick={() => move(1)} disabled={day >= today} aria-label="Next day">
          ›
        </button>
        <span className="daily-space" />
        <button
          className="btn small"
          disabled={!data}
          onClick={() =>
            void hub
              .dailyText(day)
              .then((t) => navigator.clipboard.writeText(t))
              .then(() => setCopied(true))
              .catch((e) => setErr(errorText(e)))
          }
        >
          {copied ? 'Copied' : 'Copy'}
        </button>
      </div>
      <div className="daily">
        {err && <p className="form-error">{err}</p>}
        {!data && !err && <p className="muted">Looking through the conversations…</p>}
        {data && !data.projects.length && <p className="muted">Nothing was worked on.</p>}
        {data?.projects.map((p) => (
          <section key={p.cwd}>
            <h3 title={p.cwd}>{p.name}</h3>
            {p.instances.map((i) => (
              <button key={i.id} className="daily-row" onClick={() => onSelect(i.id)}>
                <span className="daily-top">
                  <AgentBadge agent={i.agent} compact />
                  <b className="truncate">{i.title}</b>
                  <small>{statusLabelOf(i.status)}</small>
                </span>
                {i.waits && <span className="daily-waits">{i.waits}</span>}
                {i.answer && <span className="daily-answer">{i.answer}</span>}
              </button>
            ))}
            {p.commits.length > 0 && (
              <div className="daily-commits">
                <span className="muted small">{p.commits.length === 1 ? '1 commit' : `${p.commits.length} commits`}</span>
                {p.commits.map((c) => (
                  <div key={c.hash}>
                    <code>{c.hash}</code> {c.subject}
                  </div>
                ))}
              </div>
            )}
          </section>
        ))}
      </div>
      </>
      )}
    </Modal>
  );
}
