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

function Row({ label, w, who = 'Claude' }: { label: string; w?: UsageWindow; who?: string }) {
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
        {w.used >= 100 ? `Limit reached. You can use ${who} again at ${at(w.resetsAt)} (in ${until(w.resetsAt)}).` : `${100 - used}% left. Starts again at ${at(w.resetsAt)} (in ${until(w.resetsAt)}).`}
      </div>
    </div>
  );
}

/** Plan usage in the top bar: the 5-hour limit, the weekly limit and when each starts again. */
/** 1234 → 1.2k, 2345678 → 2.3M. */
function tokens(n: number): string {
  if (n >= 1e6) return `${(n / 1e6).toFixed(n >= 1e7 ? 0 : 1)}M`;
  if (n >= 1000) return `${(n / 1000).toFixed(n >= 1e4 ? 0 : 1)}k`;
  return String(n);
}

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
  const cx = u?.codex;
  const gm = u?.gemini;
  const hasClaude = !!(five || week);
  const hasCodex = !!(cx?.fiveHour || cx?.week);
  const hasGemini = !!(gm?.fiveHour || gm?.week);
  const full = [five, week].filter((w): w is UsageWindow => !!w && w.used >= 100).sort((a, b) => b.resetsAt - a.resetsAt)[0];
  const cxFull = [cx?.fiveHour, cx?.week].filter((w): w is UsageWindow => !!w && w.used >= 100).sort((a, b) => b.resetsAt - a.resetsAt)[0];
  // Claude first; Codex when it is the only one reported.
  const main = full ?? five ?? week ?? cxFull ?? cx?.fiveHour ?? cx?.week;

  let label: string;
  if (full) label = `Limit reached · back in ${until(full.resetsAt)}`;
  else if (five) label = `${Math.round(five.used)}% · resets in ${until(five.resetsAt)}`;
  else if (week) label = `Week ${Math.round(week.used)}%`;
  else if (cxFull) label = `Codex limit reached · back in ${until(cxFull.resetsAt)}`;
  else if (cx?.fiveHour) label = `Codex ${Math.round(cx.fiveHour.used)}% · resets in ${until(cx.fiveHour.resetsAt)}`;
  else if (cx?.week) label = `Codex week ${Math.round(cx.week.used)}%`;
  else label = 'Usage';
  // With both reported, the button also shows how much Codex has used.
  const cxMain = cxFull ?? cx?.fiveHour ?? cx?.week;
  const cxExtra = hasClaude && hasCodex && cxMain ? ` · Codex ${Math.round(cxMain.used)}%` : '';
  // Gemini's share, when another plan is shown first.
  const gmMain = [gm?.fiveHour, gm?.week].filter((w): w is UsageWindow => !!w).sort((a, b) => b.used - a.used)[0];
  // Plans that show no limits (Google Workspace): the tokens Gemini used today instead.
  const gmTok = gm?.today;
  const gmTotal = gmTok ? gmTok.input + gmTok.cached + gmTok.output : 0;
  const gmExtra = !(hasClaude || hasCodex) ? '' : gmMain ? ` · Gemini ${Math.round(gmMain.used)}%` : gmTok ? ` · Gemini ${tokens(gmTotal)} today` : '';
  if (!hasClaude && !hasCodex && gmMain) label = gmMain.used >= 100 ? `Gemini limit reached · back in ${until(gmMain.resetsAt)}` : `Gemini ${Math.round(gmMain.used)}%`;
  else if (!hasClaude && !hasCodex && gmTok) label = `Gemini ${tokens(gmTotal)} tokens today`;
  const shown = main ?? gmMain;

  return (
    <div className="us" ref={ref}>
      <button className={`tb-btn us-btn ${shown ? level(shown.used) : 'none'}`} onClick={() => setOpen((o) => !o)} aria-expanded={open} title="How much of your plans is used">
        {shown && (
          <span className="us-mini" aria-hidden="true">
            <i style={{ width: `${Math.max(4, Math.round(shown.used))}%` }} />
          </span>
        )}
        {label}
        {cxExtra && <span className={`us-codex ${cxMain ? level(cxMain.used) : ''}`}>{cxExtra}</span>}
        {gmExtra && <span className={`us-gemini ${gmMain ? level(gmMain.used) : ''}`}>{gmExtra}</span>}
      </button>
      {open && (
        <div className="us-pop" role="dialog" aria-label="Plan usage">
          <div className="us-title">Claude plan usage</div>
          <Row label="Current 5-hour window" w={five} />
          <Row label="This week" w={week} />
          {hasCodex && cx && (
            <>
              <div className="us-title us-title-2">Codex plan usage{cx.plan ? ` (${cx.plan})` : ''}</div>
              {cx.fiveHour && <Row label="Current 5-hour window" w={cx.fiveHour} who="Codex" />}
              {cx.week && <Row label="This week" w={cx.week} who="Codex" />}
              <p className="set-desc">Codex writes this into its conversation files after each answer (last {ago(cx.at)}), also when you use it in an editor.</p>
            </>
          )}
          {hasGemini && gm && (
            <>
              <div className="us-title us-title-2">Gemini plan usage{gm.plan ? ` (${gm.plan})` : ''}</div>
              {gm.fiveHour && <Row label="Current 5-hour window" w={gm.fiveHour} who="Gemini" />}
              {gm.week && <Row label="This week" w={gm.week} who="Gemini" />}
              <p className="set-desc">The Antigravity CLI tells this when asked (last {ago(gm.at)}); iAgentHub asks every few minutes while a Gemini chat runs.</p>
            </>
          )}
          {gmTok && (
            <>
              <div className="us-title us-title-2">Gemini today{!hasGemini && gm?.plan ? ` (${gm.plan})` : ''}</div>
              <div className="us-tokens">
                <span>
                  <b>{tokens(gmTotal)} tokens</b> in {gmTok.answers} {gmTok.answers === 1 ? 'answer' : 'answers'}
                </span>
                <span className="muted">
                  {tokens(gmTok.input)} new input · {tokens(gmTok.cached)} from the cache · {tokens(gmTok.output)} written
                </span>
              </div>
              <p className="set-desc">
                {gm?.noLimits && !hasGemini
                  ? 'Your Google plan does not show its limits here. With Google Workspace your administrator sees them in the Google Admin console. '
                  : ''}
                Counted from Gemini's conversation files on this computer since midnight.
              </p>
            </>
          )}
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
