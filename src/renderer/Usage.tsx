import { useEffect, useRef, useState } from 'react';
import type { UsageState, UsageWindow } from '../shared/types';
import { hub } from './api';

function until(t: number): string {
  const m = Math.max(1, Math.round((t - Date.now()) / 60_000));
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h} h ${m % 60} min`;
  const d = Math.floor(h / 24);
  return d === 1 ? '1 day' : `${d} days`;
}

function at(t: number): string {
  const d = new Date(t);
  const hm = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  return d.toDateString() === new Date().toDateString() ? hm : `${d.toLocaleDateString([], { weekday: 'long' })} ${hm}`;
}

function ago(t: number): string {
  return Date.now() - t < 60_000 ? 'just now' : `${until(Date.now() + (Date.now() - t))} ago`;
}

function level(u: number): string {
  return u >= 100 ? 'full' : u >= 80 ? 'high' : '';
}

function Row({ label, w }: { label: string; w?: UsageWindow }) {
  if (!w)
    return (
      <div className="us-row">
        <div className="us-label">{label}</div>
        <div className="set-desc">No report yet.</div>
      </div>
    );
  const used = Math.round(w.used);
  return (
    <div className={`us-row ${level(w.used)}`}>
      <div className="us-label">
        {label}
        <span className="us-pct">{used}% used</span>
      </div>
      <div className="us-bar">
        <i style={{ width: `${Math.max(2, used)}%` }} />
      </div>
      <div className="set-desc">
        {w.used >= 100 ? `Limit reached. You can use Claude again at ${at(w.resetsAt)} (in ${until(w.resetsAt)}).` : `${100 - used}% left. Starts again at ${at(w.resetsAt)} (in ${until(w.resetsAt)}).`}
      </div>
    </div>
  );
}

/** Plan usage in the top bar: the 5-hour limit, the weekly limit and when each starts again. */
export function UsageMeter() {
  const [u, setU] = useState<UsageState | null>(null);
  const [open, setOpen] = useState(false);
  const [, tick] = useState(0);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    void hub.usage().then(setU);
    const off = hub.onUsage(setU);
    const t = setInterval(() => tick((x) => x + 1), 30_000);
    return () => {
      off();
      clearInterval(t);
    };
  }, []);

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    const key = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    window.addEventListener('mousedown', close);
    window.addEventListener('keydown', key);
    return () => {
      window.removeEventListener('mousedown', close);
      window.removeEventListener('keydown', key);
    };
  }, [open]);

  const five = u?.fiveHour;
  const week = u?.week;
  const full = [five, week].filter((w): w is UsageWindow => !!w && w.used >= 100).sort((a, b) => b.resetsAt - a.resetsAt)[0];
  const main = full ?? five ?? week;

  let label: string;
  if (full) label = `Limit reached · back in ${until(full.resetsAt)}`;
  else if (five) label = `${Math.round(five.used)}% · resets in ${until(five.resetsAt)}`;
  else if (week) label = `Week ${Math.round(week.used)}%`;
  else label = 'Usage';

  return (
    <div className="us" ref={ref}>
      <button className={`tb-btn us-btn ${main ? level(main.used) : 'none'}`} onClick={() => setOpen((o) => !o)} aria-expanded={open} title="How much of your Claude plan is used">
        {main && (
          <span className="us-mini" aria-hidden="true">
            <i style={{ width: `${Math.max(4, Math.round(main.used))}%` }} />
          </span>
        )}
        {label}
      </button>
      {open && (
        <div className="us-pop" role="dialog" aria-label="Plan usage">
          <div className="us-title">Claude plan usage</div>
          <Row label="Current 5-hour window" w={five} />
          <Row label="This week" w={week} />
          <p className="set-desc">
            {u?.ownStatusLine
              ? 'You have your own status line in Claude Code settings, so iAgentHub does not add the one that reports usage.'
              : u?.at
                ? `Claude Code reports this after each answer (last report ${ago(u.at)}). Each instance also shows it in its bottom line.`
                : 'Claude Code reports this after the first answer in an instance started here. Only Pro and Max plans have these limits.'}
          </p>
        </div>
      )}
    </div>
  );
}
