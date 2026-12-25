import { useEffect, useState } from 'react';
import type { AgentKind, ChatPlaceQuestion, WaitingProject } from '../shared/types';
import { errorText, hub } from './api';
import { Modal } from './Modals';
import './takeover.css';

type Asked = { q: ChatPlaceQuestion; answer: (ok: boolean) => void };
let show: ((a: Asked | null) => void) | null = null;

type Told = { text: string; answer: (a: 'again' | 'anyway' | null) => void };
let tell: ((a: Told | null) => void) | null = null;

/** The project folder here that is behind its Git server, for Get the new commits. */
export const behindFolder = (error: string) => / here \((.+?)\) is \d+ commits? behind its Git server/.exec(error)?.[1];

/**
 * Before a conversation continues here: its folder is settled; if it is open on another computer it is taken over, if the
 * user agrees, and closes there. Its latest state always comes here first, with the project's files when they are synced.
 * When something is not as it should be, the user is told before anything closes and decides.
 */
export async function continueHere(agent: AgentKind, id: string, say: (text: string) => void, where?: string): Promise<boolean> {
  if (!id) return true;
  for (let i = 0; i < 3; i++) {
    if (!(await placeFirst(id, say, i === 0))) return false;
    const w = (i === 0 && where) || (await hub.openOn(id));
    if (w && i === 0 && !window.confirm(`This conversation is open on ${w}.\n\nTake it over? It closes there and continues here.`)) return false;
    for (let seen = ''; ; ) {
      try {
        await hub.takeOver(agent, id, seen);
        break;
      } catch (e) {
        const text = errorText(e);
        const a = await new Promise<'again' | 'anyway' | null>((answer) => (tell ? tell({ text, answer }) : answer(null)));
        if (!a) return false;
        if (a === 'again') continue;
        // Said before it closed there: it closes now. Otherwise it goes on with what is here.
        if (!text.includes('Nothing was closed yet')) break;
        seen += `\n${text}`;
      }
    }
    // The last sync may have told only now which project it works in.
    const r = await hub.chatPlace(id);
    if (r.opened) say(`Opened in ${r.opened}, the folder of its project on this computer.`);
    if (!r.ask && !r.opened) return true;
  }
  return true;
}

/** What Git or the other computer had to say before a chat goes on here. */
function ToldDialog({ told, close }: { told: Told; close: () => void }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const behind = behindFolder(told.text);
  const done = (a: 'again' | 'anyway' | null) => {
    close();
    told.answer(a);
  };
  const pull = async () => {
    setBusy(true);
    setErr('');
    try {
      await hub.devicesPull(behind!);
      done('again');
    } catch (e) {
      setErr(errorText(e));
      setBusy(false);
    }
  };
  return (
    <Modal title="Before this chat goes on here" onClose={() => !busy && done(null)} wide>
      <div className="takeover chat-told">
        <p className="takeover-why">{told.text}</p>
        {err && <p className="takeover-note err-text">{err}</p>}
        <div className="takeover-actions">
          <button type="button" className="btn" disabled={busy} onClick={() => done(null)}>
            Cancel
          </button>
          <button type="button" className="btn" disabled={busy} onClick={() => done('anyway')}>
            Continue here anyway
          </button>
          {behind && (
            <button type="button" className="btn primary" title="git pull, only when nothing here is in the way" disabled={busy} onClick={() => void pull()}>
              {busy ? 'Getting them…' : 'Get the new commits'}
            </button>
          )}
        </div>
      </div>
    </Modal>
  );
}

/** Projects of chats open on the other computer that have no folder here: each gets one right here. */
export function WaitingProjects({ list, onDone }: { list: WaitingProject[]; onDone?: () => void }) {
  const [state, setState] = useState<Record<string, { busy?: 'clone' | 'pick'; err?: string; dir?: string }>>({});
  const busy = Object.values(state).some((s) => s.busy);
  const settle = async (p: WaitingProject, folder?: string) => {
    setState((s) => ({ ...s, [p.cwd]: { busy: folder ? 'pick' : 'clone' } }));
    try {
      const dir = await hub.settleWaiting(p.peerId, p.cwd, folder);
      setState((s) => ({ ...s, [p.cwd]: { dir } }));
      onDone?.();
    } catch (e) {
      setState((s) => ({ ...s, [p.cwd]: { err: errorText(e) } }));
    }
  };
  return (
    <>
      {list.map((p) => {
        const st = state[p.cwd] ?? {};
        return (
          <div key={p.peerId + p.cwd} className={`takeover-group ${st.dir ? 'done' : ''}`}>
            <p className="takeover-why">{p.name} has no folder on this computer yet.</p>
            <p className="takeover-chats">There: {p.cwd}</p>
            {st.dir && <p className="takeover-note">Its folder here is {st.dir}.{onDone ? '' : ' Now Take over again.'}</p>}
            {st.err && <p className="takeover-note err-text">{st.err}</p>}
            {!st.dir && (
              <div className="takeover-row">
                {p.git && (
                  <button type="button" className="btn small primary" disabled={busy} title={`Into ${p.target}`} onClick={() => void settle(p)}>
                    {st.busy === 'clone' ? 'Cloning…' : 'Clone with Git'}
                  </button>
                )}
                <button
                  type="button"
                  className={`btn small ${p.git ? '' : 'primary'}`}
                  disabled={busy}
                  onClick={() => void hub.pickFolder(p.target, 'Folder of this project').then((f) => (f ? settle(p, f) : undefined))}
                >
                  {st.busy === 'pick' ? 'Bringing its chats…' : 'Choose folder…'}
                </button>
              </div>
            )}
          </div>
        );
      })}
    </>
  );
}

/** Settles the folder of a chat from another computer before it opens. False: the user did not choose one. */
export async function placeFirst(id: string, say: (text: string) => void, sync = true): Promise<boolean> {
  const r = await hub.chatPlace(id, sync);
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
  const [told, setTold] = useState<Told | null>(null);
  useEffect(() => {
    tell = setTold;
    show = (a) => {
      setErr('');
      setBusy('');
      setAsked(a);
    };
    return () => {
      show = null;
      tell = null;
    };
  }, []);
  if (told) return <ToldDialog key={told.text} told={told} close={() => setTold(null)} />;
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
    none: q.folders.length ? `Is one of these ${q.repo}? The address is not exactly the same.` : `The project ${q.repo} is not on this computer yet.`,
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
