import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { GitCommitDetails, GitCommitFile, GitHistory, GitHistoryCommit, GitRef, GitState } from '../shared/types';
import { errorText, hub } from './api';
import { DiffView } from './DiffView';
import { layoutGraph, mergeNames, type GraphRow } from './gitGraph';
import './git.css';

const PAGE = 150;
const COL = 16;
const LEFT = 14;
/** More columns than this are drawn on top of each other, so the text keeps its place. */
const MAX_COLS = 9;
const ROW = 50;
/** The row for what is not committed yet. */
const WORK = 'work';

const x = (col: number) => LEFT + Math.min(col, MAX_COLS - 1) * COL;

function Lines({ row, width, height, kind }: { row: GraphRow; width: number; height: number; kind: 'commit' | 'merge' | 'head' | 'work' }) {
  const cx = x(row.col);
  const cy = height / 2;
  const curve = (from: number, y1: number, to: number, y2: number) => {
    if (from === to) return `M${from} ${y1}V${y2}`;
    const mid = (y1 + y2) / 2;
    return `M${from} ${y1}C${from} ${mid} ${to} ${mid} ${to} ${y2}`;
  };
  return (
    <svg className="gg" width={width} height={height} aria-hidden="true">
      {row.past.map((l) => (
        <path key={`p${l.col}`} className={`gl g${l.color}`} d={`M${x(l.col)} 0V${height}`} />
      ))}
      {row.into.map((l) => (
        <path key={`i${l.col}`} className={`gl g${l.color}`} d={curve(x(l.col), 0, cx, cy)} />
      ))}
      {row.out.map((l, i) => (
        <path key={`o${i}`} className={`gl g${l.color} ${kind === 'work' ? 'dashed' : ''}`} d={curve(cx, cy, x(l.col), height)} />
      ))}
      {kind === 'head' && <circle className={`halo g${row.color}`} cx={cx} cy={cy} r={9} />}
      <circle className={`dot ${kind} g${row.color}`} cx={cx} cy={cy} r={kind === 'merge' ? 6 : 5} />
      {kind === 'merge' && <circle className={`core g${row.color}`} cx={cx} cy={cy} r={2.2} />}
    </svg>
  );
}

/** Lines that go on under the name of a day. */
function DayLines({ row, width, height }: { row: GraphRow; width: number; height: number }) {
  return (
    <svg className="gg" width={width} height={height} aria-hidden="true">
      {[...row.past, ...row.into].map((l) => (
        <path key={l.col} className={`gl g${l.color}`} d={`M${x(l.col)} 0V${height}`} />
      ))}
    </svg>
  );
}

export function MergeIcon() {
  return (
    <svg className="merge-icon" width="13" height="13" viewBox="0 0 16 16" aria-hidden="true">
      <circle cx="4" cy="3.2" r="1.9" />
      <circle cx="4" cy="12.8" r="1.9" />
      <circle cx="12" cy="9" r="1.9" />
      <path d="M4 5.1v5.8M4 5.2C4.3 7.8 6.6 9 10.1 9" />
    </svg>
  );
}

function dayName(t: number): string {
  const d = new Date(t);
  const today = new Date();
  if (d.toDateString() === today.toDateString()) return 'Today';
  const y = new Date(today);
  y.setDate(today.getDate() - 1);
  if (d.toDateString() === y.toDateString()) return 'Yesterday';
  return d.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', ...(d.getFullYear() === today.getFullYear() ? {} : { year: 'numeric' }) });
}
const clock = (t: number) => new Date(t).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
const count = (n: number, one: string) => `${n.toLocaleString('en-US')} ${n === 1 ? one : one + 's'}`;

/** The names on a commit. The server's copy of a branch that stands on the same commit is only a mark on that branch. */
function Refs({ refs, color }: { refs: GitRef[]; color: number }) {
  const local = refs.filter((r) => r.kind === 'branch');
  const short = (n: string) => n.slice(n.indexOf('/') + 1);
  const both = new Set(refs.filter((r) => r.kind === 'remote' && local.some((l) => l.name === short(r.name))).map((r) => short(r.name)));
  const list = refs.filter((r) => r.kind !== 'remote' || !both.has(short(r.name)));
  return (
    <>
      {list.map((r) => (
        <span
          key={r.kind + r.name}
          className={`ref ${r.kind} g${color} ${r.current ? 'current' : ''}`}
          title={r.kind === 'tag' ? `Tag ${r.name}` : r.kind === 'remote' ? `${r.name}: where this branch stands on the server` : `Branch ${r.name}${r.current ? ', the one this folder is on' : ''}${both.has(r.name) ? '. The server has it too' : ''}`}
        >
          {r.name}
          {r.kind === 'branch' && both.has(r.name) && <i>on server</i>}
        </span>
      ))}
    </>
  );
}

function MergeText({ c }: { c: { subject: string } }) {
  const m = mergeNames(c.subject);
  if (!m.from) return <span className="gh-subject truncate">{c.subject}</span>;
  return (
    <span className="gh-subject merge truncate" title={c.subject}>
      <b>{m.from}</b>
      {m.into && (
        <>
          <span className="arrow"> into </span>
          <b>{m.into}</b>
        </>
      )}
      {m.pr && <span className="arrow"> #{m.pr}</span>}
    </span>
  );
}

function FileRow({ cwd, hash, f }: { cwd: string; hash: string; f: GitCommitFile }) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState<string | null>(null);
  const cut = f.path.lastIndexOf('/') + 1;
  const toggle = () => {
    setOpen(!open);
    if (!open && text === null) void hub.gitCommitDiff(cwd, hash, f.path, f.from).then(setText, (e) => setText(errorText(e)));
  };
  return (
    <li className={open ? 'open' : ''}>
      <button type="button" onClick={toggle} aria-expanded={open} title={f.from ? `${f.from} → ${f.path}` : f.path}>
        <span className={`git-code c-${f.label.toLowerCase().replace(/\s+/g, '-')}`}>{f.label}</span>
        <span className="gd-path truncate">
          {f.path.slice(cut)}
          <small>{f.from ? `was ${f.from}` : f.path.slice(0, cut).replace(/\/$/, '')}</small>
        </span>
        {f.binary ? (
          <span className="gd-num muted">binary</span>
        ) : (
          <span className="gd-num">
            {!!f.add && <b className="add">+{f.add}</b>}
            {!!f.del && <b className="del">−{f.del}</b>}
          </span>
        )}
      </button>
      {open && (text === null ? <p className="muted small pad">Reading…</p> : <DiffView text={text} />)}
    </li>
  );
}

function Details({ cwd, c, onGo }: { cwd: string; c: GitHistoryCommit; onGo: (hash: string) => void }) {
  const [d, setD] = useState<GitCommitDetails | null>(null);
  const [error, setError] = useState('');
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    let live = true;
    setD(null);
    setError('');
    setCopied(false);
    hub.gitCommitDetails(cwd, c.hash).then(
      (r) => live && setD(r),
      (e) => live && setError(errorText(e)),
    );
    return () => {
      live = false;
    };
  }, [cwd, c.hash]);
  const merge = c.parents.length > 1;
  const names = merge ? mergeNames(c.subject) : {};
  const total = d ? d.add + d.del : 0;
  return (
    <div className="gd">
      <div className="gd-top">
        <span className={`gd-kind ${merge ? 'merge' : ''}`}>
          {merge && <MergeIcon />}
          {merge ? 'Merge' : c.parents.length ? 'Commit' : 'First commit'}
        </span>
        <span className="muted">
          {c.author}, {dayName(c.date)} {clock(c.date)}
        </span>
        <button
          type="button"
          className="gd-hash"
          title="Copy the whole commit number"
          onClick={() => void navigator.clipboard.writeText(c.hash).then(() => setCopied(true))}
        >
          {copied ? 'Copied' : c.short}
        </button>
      </div>
      <h3>{c.subject}</h3>
      {merge && names.from && (
        <div className="gd-flow">
          <span className="ref branch">{names.from}</span>
          <span className="gd-arrow" aria-label="went into" />
          <span className="ref branch current">{names.into ?? 'this branch'}</span>
        </div>
      )}
      {d?.body && <p className="gd-body">{d.body}</p>}
      {c.unpushed && <p className="gd-note">Only on this computer: not pushed to the server yet.</p>}
      {error && <p className="form-error">{error}</p>}
      {!d && !error && <p className="muted small">Reading…</p>}
      {d && merge && (
        <section>
          <h4>{d.brought.length ? `Brought in ${d.broughtMore ? 'more than ' : ''}${count(d.brought.length, 'commit')}` : 'Brought in no new commits'}</h4>
          <ul className="gd-brought">
            {d.brought.map((b) => (
              <li key={b.hash}>
                <button type="button" onClick={() => onGo(b.hash)} title={b.subject}>
                  <span className="truncate">{b.subject}</span>
                  <small>{b.author}</small>
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
      {d && (
        <section>
          <h4>
            {d.fileCount ? count(d.fileCount, 'file') + ' changed' : 'No files changed'}
            {total > 0 && (
              <span className="gd-sum">
                <b className="add">+{d.add.toLocaleString('en-US')}</b> <b className="del">−{d.del.toLocaleString('en-US')}</b>
                <i className="gd-bar">
                  <i style={{ width: `${(d.add / total) * 100}%` }} />
                </i>
              </span>
            )}
          </h4>
          <ul className="gd-files">
            {d.files.map((f) => (
              <FileRow key={d.hash + f.path} cwd={cwd} hash={d.hash} f={f} />
            ))}
          </ul>
          {d.fileCount > d.files.length && <p className="muted small">And {count(d.fileCount - d.files.length, 'more file')}.</p>}
        </section>
      )}
    </div>
  );
}

/** The History tab: the branches as lines, where they part and where they are merged, and what the chosen commit changed. */
export function GitHistoryView({ cwd, st, onChanges }: { cwd: string; st: GitState; onChanges: () => void }) {
  const [all, setAll] = useState(true);
  const [limit, setLimit] = useState(PAGE);
  const [h, setH] = useState<GitHistory | null>(null);
  const [error, setError] = useState('');
  const [sel, setSel] = useState<string | null>(null);
  const [away, setAway] = useState(false);
  const list = useRef<HTMLDivElement>(null);

  // `st` is read again every few seconds; the same answer keeps the picture as it is.
  useEffect(() => {
    let live = true;
    hub.gitHistory(cwd, all, limit).then(
      (r) => {
        if (!live) return;
        setError('');
        setH((o) => (o && o.key === r.key && o.commits.length === r.commits.length ? o : r));
      },
      (e) => live && setError(errorText(e)),
    );
    return () => {
      live = false;
    };
  }, [cwd, all, limit, st]);

  const dirty = st.files.length > 0;
  const { rows, cols } = useMemo(() => {
    if (!h) return { rows: [], cols: 1 };
    const work = dirty && h.head ? [{ hash: WORK, parents: [h.head] }] : [];
    return layoutGraph([...work, ...h.commits], work.length ? WORK : h.head);
  }, [h, dirty]);
  const byHash = useMemo(() => new Map((h?.commits ?? []).map((c) => [c.hash, c])), [h]);
  const chosen = byHash.get(sel ?? '') ?? byHash.get(h?.head ?? '') ?? h?.commits[0];

  const go = useCallback(
    (hash: string) => {
      setAway(!byHash.has(hash));
      if (!byHash.has(hash)) return;
      setSel(hash);
      list.current?.querySelector(`[data-hash="${hash}"]`)?.scrollIntoView({ block: 'nearest' });
    },
    [byHash],
  );

  if (!h) return error ? <p className="form-error">{error}</p> : <p className="muted pad">Reading the history…</p>;
  if (!h.commits.length) return <p className="muted pad">No commits yet. Your first commit saves the current state of the project.</p>;

  const width = x(Math.min(cols, MAX_COLS) - 1) + LEFT;
  const shift = dirty && h.head ? 1 : 0;
  const move = (e: React.KeyboardEvent) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    const all = [...(list.current?.querySelectorAll<HTMLButtonElement>('button[data-hash]') ?? [])];
    const to = all[all.indexOf(document.activeElement as HTMLButtonElement) + (e.key === 'ArrowDown' ? 1 : -1)];
    if (!to) return;
    e.preventDefault();
    to.focus();
    setSel(to.dataset.hash!);
  };

  return (
    <div className="gh">
      <div className="gh-head">
        <div className="segmented small" role="radiogroup" aria-label="Which commits">
          <button type="button" role="radio" aria-checked={all} className={all ? 'on' : ''} onClick={() => setAll(true)}>
            All branches
          </button>
          <button type="button" role="radio" aria-checked={!all} className={all ? '' : 'on'} onClick={() => setAll(false)}>
            Only {st.branch ?? 'this branch'}
          </button>
        </div>
        <span className="gh-legend">
          <span><i className="k" /> Commit</span>
          <span><i className="k k-merge" /> Merge</span>
          <span><i className="k k-head" /> You are here</span>
        </span>
      </div>
      {error && <p className="form-error">{error}</p>}
      <div className="gh-split">
        <div className="gh-list" ref={list} onKeyDown={move}>
          {shift > 0 && (
            <button type="button" className="gh-row work" style={{ height: ROW }} onClick={onChanges}>
              <Lines row={rows[0]} width={width} height={ROW} kind="work" />
              <span className="gh-text">
                <span className="gh-line">
                  <span className="gh-subject">Not committed yet</span>
                </span>
                <span className="gh-meta">{count(st.files.length, 'file')} changed. Open Changes to commit them.</span>
              </span>
            </button>
          )}
          {h.commits.map((c, i) => {
            const row = rows[i + shift];
            const merge = c.parents.length > 1;
            const day = dayName(c.date);
            const newDay = i === 0 || dayName(h.commits[i - 1].date) !== day;
            return (
              <div key={c.hash}>
                {newDay && (
                  <div className="gh-day">
                    <DayLines row={row} width={width} height={26} />
                    <span>{day}</span>
                  </div>
                )}
                <button type="button" data-hash={c.hash} className={`gh-row ${merge ? 'is-merge' : ''} ${chosen === c ? 'on' : ''}`} aria-current={chosen === c} style={{ height: ROW }} onClick={() => { setAway(false); setSel(c.hash); }}>
                  <Lines row={row} width={width} height={ROW} kind={merge ? 'merge' : c.head ? 'head' : 'commit'} />
                  <span className="gh-text">
                    <span className="gh-line">
                      {merge && (
                        <span className="merge-tag">
                          <MergeIcon /> Merge
                        </span>
                      )}
                      {merge ? <MergeText c={c} /> : <span className="gh-subject truncate" title={c.subject}>{c.subject}</span>}
                      <Refs refs={c.refs} color={row.color} />
                    </span>
                    <span className="gh-meta">
                      <span className="truncate">{c.author}</span>
                      <span>{clock(c.date)}</span>
                      {c.files !== undefined && <span>{count(c.files, 'file')}</span>}
                      {c.unpushed && <span className="unpushed">Not pushed</span>}
                    </span>
                  </span>
                </button>
              </div>
            );
          })}
          {h.more && limit < 1000 && (
            <button type="button" className="btn small gh-more" onClick={() => setLimit((n) => n + PAGE)}>
              Show older commits
            </button>
          )}
        </div>
        <div className="gh-side">
          {away && <p className="gd-note">That commit is older than the ones in the list. Use Show older commits at the end of the list.</p>}
          {chosen && <Details cwd={cwd} c={chosen} onGo={go} />}
        </div>
      </div>
    </div>
  );
}
