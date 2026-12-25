import { useEffect, useState } from 'react';
import type { ChatPlaceQuestion } from '../shared/types';
import { errorText, hub } from './api';
import { Modal } from './Modals';
import './takeover.css';

type Asked = { q: ChatPlaceQuestion; answer: (ok: boolean) => void };
let show: ((a: Asked | null) => void) | null = null;

/** Settles the folder of a chat from another computer before it opens. False: the user did not choose one. */
export async function placeFirst(id: string, say: (text: string) => void): Promise<boolean> {
  const r = await hub.chatPlace(id);
  if (r.opened) say(`Opened in ${r.opened}, the folder of its project on this computer.`);
  if (!r.ask) return true;
  const q = r.ask;
  return new Promise<boolean>((resolve) => {
    if (!show) return resolve(false);
    show({ q, answer: resolve });
  });
}

/** Asks where a chat from another computer goes on here. Asked once; the answer is remembered on this computer. */
export function ChatPlaceDialog() {
  const [asked, setAsked] = useState<Asked | null>(null);
  const [busy, setBusy] = useState('');
  const [err, setErr] = useState('');
  useEffect(() => {
    show = (a) => {
      setErr('');
      setBusy('');
      setAsked(a);
    };
    return () => {
      show = null;
    };
  }, []);
  if (!asked) return null;
  const { q, answer } = asked;
  const done = (ok: boolean) => {
    setAsked(null);
    answer(ok);
  };
  const choose = async (what: string, c: { folder?: string; clone?: boolean; keep?: boolean }) => {
    setBusy(what);
    setErr('');
    try {
      await hub.setChatPlace(q.id, c);
      done(true);
    } catch (e) {
      setErr(errorText(e));
      setBusy('');
    }
  };
  const pick = async () => {
    const folder = await hub.pickFolder(q.folders[0] ?? q.cloneTo, 'Folder of this project');
    if (folder) await choose('pick', { folder });
  };
  const why = {
    many: `This computer has several copies of ${q.repo}. Which one does the chat go on in?`,
    none: `The project ${q.repo} is not on this computer yet.`,
    nogit: 'This project has no Git, so iAgentHub can not tell which folder here is the same one.',
    home: 'It was in the home folder there, not in a project.',
  }[q.why];
  const home = q.why === 'home' || (!!q.keep && q.guessed);
  return (
    <Modal title={`Where does “${q.name}” go on?`} onClose={() => !busy && done(false)} wide>
      <div className="takeover chat-place">
        <p className="takeover-lead">
          {why} You are asked once; iAgentHub remembers it on this computer.
        </p>
        <p className="takeover-note">
          On {q.computer}: {q.there}
          {q.guessed ? ' (the project whose files it changed; it was started in the home folder)' : ''}
        </p>
        {q.folders.length > 0 && (
          <div className="takeover-list">
            {q.folders.map((f) => (
              <button key={f} type="button" className="chat-place-folder" disabled={!!busy} onClick={() => void choose(f, { folder: f })}>
                {f}
              </button>
            ))}
          </div>
        )}
        {q.keep && !home && (
          <button type="button" className="chat-place-folder" disabled={!!busy} onClick={() => void choose('keep', { keep: true })}>
            {q.keep}
            <small>The folder with the same name or place</small>
          </button>
        )}
        {err && <p className="takeover-note err-text">{err}</p>}
        <div className="takeover-actions">
          <button type="button" className="btn" disabled={!!busy} onClick={() => done(false)}>
            Cancel
          </button>
          {q.keep && home && (
            <button type="button" className="btn" disabled={!!busy} title={q.keep} onClick={() => void choose('keep', { keep: true })}>
              Use the home folder
            </button>
          )}
          <button type="button" className={`btn ${q.cloneTo || q.folders.length || (q.keep && !home) ? '' : 'primary'}`} disabled={!!busy} onClick={() => void pick()}>
            Choose folder…
          </button>
          {q.cloneTo && (
            <button type="button" className="btn primary" disabled={!!busy} title={`Into ${q.cloneTo}`} onClick={() => void choose('clone', { clone: true })}>
              {busy === 'clone' ? 'Cloning…' : q.repo?.startsWith('github.com/') ? 'Clone from GitHub' : 'Clone with Git'}
            </button>
          )}
        </div>
      </div>
    </Modal>
  );
}
