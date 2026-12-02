import { useEffect, useMemo, useRef, useState } from 'react';
import './palette.css';

export interface Command {
  id: string;
  kind: 'Instance' | 'Prompt' | 'Settings' | 'Command';
  title: string;
  hint?: string;
  run: () => void;
}

/** Lower is better: the start, the start of a word, inside a word; -1 does not fit. */
export function rank(title: string, words: string[]): number {
  const t = title.toLowerCase();
  let score = 0;
  for (const w of words) {
    const i = t.indexOf(w);
    if (i < 0) return -1;
    if (i === 0) continue;
    let at = i;
    // A later place can be the start of a word.
    while (at >= 0 && /[\p{L}\p{N}]/u.test(t[at - 1])) at = t.indexOf(w, at + 1);
    score += at >= 0 ? 1 : 2;
  }
  return score;
}

export function Palette({ commands, onClose }: { commands: Command[]; onClose: () => void }) {
  const [query, setQuery] = useState('');
  const [at, setAt] = useState(0);
  const list = useRef<HTMLDivElement>(null);
  const found = useMemo(() => {
    const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
    return commands
      .map((c, i) => ({ c, i, r: rank(`${c.title}${c.hint ? ` ${c.hint}` : ''}`, words) }))
      .filter((x) => x.r >= 0)
      .sort((a, b) => a.r - b.r || a.i - b.i)
      .slice(0, 60)
      .map((x) => x.c);
  }, [commands, query]);
  useEffect(() => setAt(0), [query]);
  useEffect(() => {
    list.current?.querySelector('.on')?.scrollIntoView({ block: 'nearest' });
  }, [at, found]);
  const pick = (c: Command | undefined) => {
    if (!c) return;
    onClose();
    c.run();
  };
  return (
    <div className="scrim palette-scrim" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="palette" role="dialog" aria-modal="true" aria-label="Quick command">
        <input
          autoFocus
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Instance, prompt, setting or command"
          aria-label="Quick command"
          spellCheck={false}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
              e.preventDefault();
              setAt((i) => (found.length ? (i + (e.key === 'ArrowDown' ? 1 : -1) + found.length) % found.length : 0));
            } else if (e.key === 'Enter') {
              e.preventDefault();
              pick(found[at]);
            } else if (e.key === 'Escape') {
              e.preventDefault();
              e.stopPropagation();
              onClose();
            }
          }}
        />
        <div className="palette-list" ref={list} role="listbox">
          {found.map((c, i) => (
            <button key={c.id} role="option" aria-selected={i === at} tabIndex={-1} className={i === at ? 'on' : ''} onMouseMove={() => setAt(i)} onClick={() => pick(c)}>
              <span className="truncate">{c.title}</span>
              <small className="truncate">{c.hint ?? c.kind}</small>
            </button>
          ))}
          {!found.length && <p className="muted small">Nothing found.</p>}
        </div>
      </div>
    </div>
  );
}
