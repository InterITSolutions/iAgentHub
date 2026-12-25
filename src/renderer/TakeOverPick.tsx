import { useEffect, useMemo, useState } from 'react';
import type { TakeOverChat, TakeOverPlan } from '../shared/types';
import { AgentBadge } from './Agents';
import { WaitingProjects } from './ChatPlace';
import { Modal } from './Modals';
import './takeover.css';

export interface TakeOverPickData {
  where: string;
  plan: TakeOverPlan;
  /** 'again': a project got its folder here, so there is more to choose from. */
  answer: (ids: string[] | 'again' | null) => void;
}

/** Which of the chats open on the other computer come here, and which stay open there. */
export function TakeOverPick({ data }: { data: TakeOverPickData }) {
  const { where, plan, answer } = data;
  const chats = useMemo(() => plan.groups.flat(), [plan]);
  const [picked, setPicked] = useState<ReadonlySet<string>>(() => new Set(chats.map((c) => c.id)));
  const [find, setFind] = useState('');
  const q = find.trim().toLowerCase();
  const shown = useMemo(() => chats.filter((c) => !q || `${c.name} ${c.project} ${c.group ?? ''}`.toLowerCase().includes(q)), [chats, q]);
  // As in the list of chats: by the user's group, otherwise by project.
  const sections = useMemo(() => {
    const m = new Map<string, TakeOverChat[]>();
    for (const c of shown) m.set(c.group || c.project, [...(m.get(c.group || c.project) ?? []), c]);
    return [...m.entries()];
  }, [shown]);
  // Taken and left chats in one folder: both computers would change the same files.
  const split = useMemo(() => plan.groups.filter((g) => g.length > 1 && g.some((c) => picked.has(c.id)) && !g.every((c) => picked.has(c.id))), [plan, picked]);
  const cancel = () => answer(null);
  const set = (list: TakeOverChat[], on: boolean) =>
    setPicked((p) => {
      const n = new Set(p);
      for (const c of list) if (on) n.add(c.id);
      else n.delete(c.id);
      return n;
    });
  const n = picked.size;
  const stay = chats.length - n;
  useEffect(() => {
    document.querySelector<HTMLInputElement>('.takeover-pick .mini-search')?.focus();
  }, []);

  return (
    <Modal title={`Take over from ${where}`} onClose={cancel} wide>
      <form
        className="takeover takeover-pick"
        onSubmit={(e) => {
          e.preventDefault();
          if (n) answer(chats.filter((c) => picked.has(c.id)).map((c) => c.id));
        }}
      >
        <p className="takeover-lead">
          Ticked chats close on {where} one after the other and go on here. A chat with work that is not committed and pushed to Git stays open on {where}, and you are told which; it does not hold back the others.
        </p>
        <div className="takeover-tools">
          <input className="mini-search" placeholder="Find a chat or project" value={find} onChange={(e) => setFind(e.target.value)} spellCheck={false} />
          <button type="button" className="btn small" onClick={() => set(shown, true)}>
            Select all
          </button>
          <button type="button" className="btn small" onClick={() => set(shown, false)}>
            Select none
          </button>
        </div>
        <div className="takeover-list">
          {sections.map(([name, list]) => {
            const on = list.filter((c) => picked.has(c.id)).length;
            return (
              <section key={name}>
                <label className="takeover-item head">
                  <input
                    type="checkbox"
                    checked={on === list.length}
                    ref={(el) => {
                      if (el) el.indeterminate = on > 0 && on < list.length;
                    }}
                    onChange={() => set(list, on < list.length)}
                  />
                  <span>{name}</span>
                  <small>
                    {on} of {list.length}
                  </small>
                </label>
                {list.map((c) => (
                  <label key={c.id} className={`takeover-item ${picked.has(c.id) ? '' : 'stays'}`}>
                    <input type="checkbox" checked={picked.has(c.id)} onChange={(e) => set([c], e.target.checked)} />
                    <AgentBadge agent={c.agent} />
                    <span className="takeover-name truncate" title={c.name}>
                      {c.name}
                    </span>
                    {c.group && <small className="truncate">{c.project}</small>}
                    {c.working && <small className="works">Working</small>}
                    {!picked.has(c.id) && <small>Stays on {where}</small>}
                  </label>
                ))}
              </section>
            );
          })}
          {!sections.length && chats.length > 0 && <p className="muted small">No chat matches.</p>}
          {!!plan.waiting?.length && <WaitingProjects list={plan.waiting} onDone={() => answer('again')} />}
        </div>
        {split.length > 0 && (
          <div className="warn">
            <strong>Some chats that share a folder would be on both computers: {[...new Set(split.map((g) => g[0].project))].join(', ')}.</strong> They can overwrite each other’s work. Take them all, or leave them all.
          </div>
        )}
        {plan.missing > 0 && (
          <p className="takeover-note">
            {plan.missing} more open there {plan.missing === 1 ? 'is' : 'are'} not in the list here yet{plan.waiting?.length ? ': their project needs a folder here first' : ''}. {plan.missing === 1 ? 'It stays' : 'They stay'} on {where}.
          </p>
        )}
        <div className="takeover-actions">
          <span className="takeover-count" aria-live="polite">
            {n} come{n === 1 ? 's' : ''} here, {stay} stay{stay === 1 ? 's' : ''} on {where}
          </span>
          <button type="button" className="btn" onClick={cancel}>
            Cancel
          </button>
          <button type="submit" className="btn primary" disabled={!n}>
            Take over {n} chat{n === 1 ? '' : 's'}
          </button>
        </div>
      </form>
    </Modal>
  );
}
