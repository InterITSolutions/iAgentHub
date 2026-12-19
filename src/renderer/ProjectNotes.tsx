import { useEffect, useState } from 'react';
import type { AgentKind, ProjectNote, ProjectNotesGroup } from '../shared/types';
import { errorText, hub } from './api';
import { ConfirmButton } from './ui';
import { dateLabel } from './util';
import './devices.css';

const who = (agent?: string) => (agent ? agent[0].toUpperCase() + agent.slice(1) : 'You');
/** The most a project keeps (main/notes.ts). */
const MAX_NOTES = 500;

/** Lower case, without accents and punctuation; every word of the search as the start of a word in the note. */
const plain = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
function matches(n: ProjectNote, q: string): boolean {
  const words = plain(q).split(' ').filter(Boolean);
  const hay = ' ' + plain(n.text) + ' ';
  return words.every((w) => hay.includes(' ' + w));
}

/** Settings → Project notes: what every agent knows about a project, shared by Claude, Codex and Gemini. */
export function ProjectNotesPanel() {
  const [groups, setGroups] = useState<ProjectNotesGroup[] | null>(null);
  const [open, setOpen] = useState('');
  const [text, setText] = useState('');
  const [editing, setEditing] = useState<{ id: string; text: string } | null>(null);
  const [error, setError] = useState('');
  const [newFor, setNewFor] = useState<{ dir: string; text: string } | null>(null);
  const [query, setQuery] = useState('');
  const [tidyAgent, setTidyAgent] = useState<AgentKind>('claude');
  const [tidied, setTidied] = useState('');

  useEffect(() => {
    void hub.projectNotes().then(setGroups);
    return hub.onProjectNotes(setGroups);
  }, []);

  const act = async (fn: () => Promise<ProjectNotesGroup[]>) => {
    setError('');
    try {
      setGroups(await fn());
      return true;
    } catch (e) {
      setError(errorText(e));
      return false;
    }
  };

  if (!groups) return <p className="set-desc">Loading…</p>;
  const g = groups.find((x) => x.project === open);
  // Pinned first, then the newest first; a search keeps only the notes with all its words.
  const shown = g ? [...g.notes].filter((n) => !query.trim() || matches(n, query)).sort((a, b) => Number(!!b.pinned) - Number(!!a.pinned) || b.at - a.at) : [];

  return (
    <div className="setup notes">
      <p className="set-intro">
        Notes about a project that every agent shares: Claude, Codex and Gemini read them before they start work in the project and add what a later chat should know, such as
        decisions, why something is done the way it is, and problems solved with their cause. So a new Codex chat knows what Claude found out yesterday. The notes are kept the same
        on your other computers for the folders you mapped there (Settings → Devices). A project is its folder; a Git worktree belongs to the project it was made from.
      </p>
      <p className="set-desc">
        Agents always get the pinned notes, such as rules and your decisions, and the newest of the others; they search the older ones when they need them. Nothing is removed by
        itself: at {MAX_NOTES} notes a project is full until you tidy it up. Tidy up starts a chat that proposes what to merge, remove or pin, and changes nothing before you agree.
      </p>
      <div className="dev-actions">
        <button
          className="btn small"
          onClick={async () => {
            const dir = await hub.pickFolder(undefined, 'Project to write a note for');
            if (dir) setNewFor({ dir, text: '' });
          }}
        >
          Write a note for a project…
        </button>
      </div>
      {newFor && (
        <form
          className="notes-add"
          onSubmit={(e) => {
            e.preventDefault();
            if (newFor.text.trim()) void act(() => hub.addProjectNoteFor(newFor.dir, newFor.text)).then((ok) => ok && setNewFor(null));
          }}
        >
          <div className="set-desc">
            For <code className="path-line">{newFor.dir}</code>
          </div>
          <textarea autoFocus value={newFor.text} onChange={(e) => setNewFor({ ...newFor, text: e.target.value })} rows={3} placeholder="One fact, short and complete in itself" />
          <div className="dev-actions">
            <button className="btn small primary" type="submit" disabled={!newFor.text.trim()}>
              Add note
            </button>
            <button className="btn small ghost" type="button" onClick={() => setNewFor(null)}>
              Cancel
            </button>
          </div>
        </form>
      )}
      {error && <div className="git-error">{error}</div>}
      {!groups.length && <p className="set-desc">No notes yet. Agents add them as they work.</p>}
      {groups.map((x) => (
        <div key={x.project}>
          <button
            className={`tool-row ${x.notes.length >= MAX_NOTES - 50 ? 'missing' : 'ok'} notes-head ${open === x.project ? 'on' : ''}`}
            onClick={() => {
              setOpen(open === x.project ? '' : x.project);
              setQuery('');
              setTidied('');
            }}
            aria-expanded={open === x.project}
          >
            <span className="tool-dot" />
            <span className="tool-text">
              <span className="set-title">{x.name}</span>
              <span className="set-desc">
                {' '}
                {x.notes.length} note{x.notes.length === 1 ? '' : 's'}
                {x.notes.some((n) => n.pinned) ? `, ${x.notes.filter((n) => n.pinned).length} pinned` : ''} · last {dateLabel(x.notes[x.notes.length - 1].at)}
                {x.notes.length >= MAX_NOTES - 50 ? ` · ${x.notes.length >= MAX_NOTES ? 'full' : 'almost full'}: tidy up` : ''}
                {x.project !== x.name.toLowerCase() ? ` · ${x.project}` : ''}
              </span>
            </span>
          </button>
          {g && g.project === x.project && (
            <div className="notes-list">
              <div className="notes-tools">
                <input className="notes-search" type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search these notes" aria-label="Search these notes" />
                <select value={tidyAgent} onChange={(e) => setTidyAgent(e.target.value as AgentKind)} aria-label="Agent that tidies up">
                  <option value="claude">Claude</option>
                  <option value="codex">Codex</option>
                  <option value="gemini">Gemini</option>
                </select>
                <button
                  className="btn small"
                  title="Starts a chat in this project that proposes what to merge, remove or pin. It changes nothing before you agree."
                  onClick={async () => {
                    setError('');
                    try {
                      await hub.tidyProjectNotes(g.project, tidyAgent);
                      setTidied(`Started "Tidy up notes: ${g.name}" in Instances. Answer its proposal there.`);
                    } catch (e) {
                      setError(errorText(e));
                    }
                  }}
                >
                  Tidy up…
                </button>
              </div>
              {tidied && <div className="set-desc">{tidied}</div>}
              {query.trim() && !shown.length && <div className="set-desc">No note has all of these words.</div>}
              {shown.map((n) => (
                <div key={n.id} className={`notes-item${n.pinned ? ' pinned' : ''}`}>
                  {editing?.id === n.id ? (
                    <textarea className="notes-edit" value={editing.text} onChange={(e) => setEditing({ id: n.id, text: e.target.value })} rows={4} autoFocus />
                  ) : (
                    <div className="notes-text">{n.text}</div>
                  )}
                  <div className="set-desc">
                    {n.pinned && <span className="badge notes-pin">Pinned</span>}
                    {who(n.agent)}
                    {n.device ? ` on ${n.device}` : ''} · {dateLabel(n.at)}
                  </div>
                  <div className="dev-actions">
                    {editing?.id === n.id ? (
                      <>
                        <button className="btn small primary" onClick={() => void act(() => hub.editProjectNote(n.id, editing.text)).then((ok) => ok && setEditing(null))}>
                          Save
                        </button>
                        <button className="btn small ghost" onClick={() => setEditing(null)}>
                          Cancel
                        </button>
                      </>
                    ) : (
                      <>
                        <button className="btn small ghost" onClick={() => setEditing({ id: n.id, text: n.text })}>
                          Edit
                        </button>
                        <button
                          className="btn small ghost"
                          title={n.pinned ? 'Agents get it like any other note again' : 'Agents always get it, before the newest notes'}
                          onClick={() => void act(() => hub.pinProjectNote(n.id, !n.pinned))}
                        >
                          {n.pinned ? 'Unpin' : 'Pin'}
                        </button>
                        <ConfirmButton label="Remove" confirmLabel="Remove this note?" className="small ghost" onConfirm={() => void act(() => hub.removeProjectNote(n.id))} />
                      </>
                    )}
                  </div>
                </div>
              ))}
              <form
                className="notes-add"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (text.trim()) void act(() => hub.addProjectNote(g.project, g.name, text)).then((ok) => ok && setText(''));
                }}
              >
                <textarea value={text} onChange={(e) => setText(e.target.value)} rows={3} placeholder={`A note for ${g.name}: one fact, short and complete in itself`} />
                <button className="btn small primary" type="submit" disabled={!text.trim()}>
                  Add note
                </button>
              </form>
            </div>
          )}
        </div>
      ))}
    </div>
  );
}
