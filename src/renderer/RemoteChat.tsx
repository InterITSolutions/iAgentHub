import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { RemoteChat, RemoteChatAction, RemoteWrap } from '../shared/types';
import { AgentBadge } from './Agents';
import { dictateInto, useDictationEnds } from './Dictation';
import { useUnsent } from './unsent';
import { UnsentFailed } from './UnsentFailed';
import { errorText, hub } from './api';
import { ConfirmButton } from './ui';
import { firstLine } from './util';
import './remoteChat.css';

function status(chat: RemoteChat) {
  if (chat.hostApproval) return 'Waits for approval on ' + chat.peerName;
  const label = { starting: 'Starting', working: 'Working', waiting: 'Needs you', idle: 'Ready', error: 'Error', ended: 'Ended' }[chat.status];
  return chat.reason ? `${label} · ${chat.reason}` : label;
}

export function RemoteRow({ chat, onOpen, selected }: { chat: RemoteChat; onOpen: () => void; selected?: boolean }) {
  return (
    <button className={`row s-${chat.status} ${selected ? 'selected' : ''}`} onClick={onOpen} title={status(chat)}>
      <span className="signal" aria-hidden="true" />
      <span className="row-body">
        <span className="row-top">
          <AgentBadge agent={chat.agent} compact />
          <span className="row-title">{chat.name}</span>
        </span>
        <span className="row-folder">Running on {chat.peerName}</span>
        <span className="row-status">{status(chat)}</span>
      </span>
    </button>
  );
}

/** Teams on other computers that are wrapped up from here: how far they are, what Cross-check found, and what to do. */
export function RemoteWraps({ wraps, open, onOpen, onTakeOver, onError }: { wraps: RemoteWrap[]; open?: string; onOpen: (peerId: string, id: string) => void; onTakeOver: (where: string) => void; onError: (m: string) => void }) {
  const go = (w: RemoteWrap, what: 'stop' | 'anyway') => void hub.remoteWrap(w.peerName, w.id, what, w.check?.at).catch((e) => onError(errorText(e)));
  return (
    <>
      {wraps.map((w) => {
        const failed = w.step !== 'done' && w.check?.status === 'failed';
        return (
          <div key={w.peerId + w.id} className={`rw-bar ${failed ? 'warn' : ''}`} role="status">
            <div className="rw-line">
              <span className="rw-text">
                <strong>
                  {w.name} on {w.peerName}
                </strong>{' '}
                {w.step === 'done'
                  ? 'All of its work is on Git.'
                  : failed
                    ? 'Cross-check found problems before the push. The manager got them and fixes them.'
                    : w.check
                      ? 'Wrapping up, 2 of 2: Cross-check looks at it before the push'
                      : w.step === 'workers'
                        ? `Wrapping up, 1 of 2: ${w.note || 'the workers hand over'}`
                        : `Wrapping up, 2 of 2: ${w.note || 'the manager merges and pushes'}`}
              </span>
              {w.manager && w.may.chats && w.manager !== open && (
                <button className="btn small" onClick={() => onOpen(w.peerId, w.manager!)}>
                  Open the manager
                </button>
              )}
              {w.step === 'done' ? (
                <button className="btn small primary" onClick={() => onTakeOver(w.peerName)}>
                  Take over now…
                </button>
              ) : null}
              <button className="btn small ghost" onClick={() => go(w, 'stop')}>
                {w.step === 'done' ? 'OK' : 'Stop wrapping up'}
              </button>
            </div>
            {failed && (
              <details>
                <summary>What it found</summary>
                <div className="rw-found">{w.check?.answer || 'It gave no reason.'}</div>
              </details>
            )}
            {failed &&
              (w.may.answers ? (
                <div className="rw-line">
                  <span className="rw-text muted">You can also let this push go as it is.</span>
                  <ConfirmButton label="Push anyway" confirmLabel="Push without the check?" danger onConfirm={() => go(w, 'anyway')} />
                </div>
              ) : (
                <p className="rw-text muted">To let it go from here, turn on “…and answer the agent’s questions in those chats” on {w.peerName} (Settings → Devices).</p>
              ))}
            {w.step !== 'done' && !w.may.chats && (
              <p className="rw-text muted">To read and answer its chats from here, turn on “Let … start chats on this computer” on {w.peerName} (Settings → Devices).</p>
            )}
          </div>
        );
      })}
    </>
  );
}

type Msg = { from: 'you' | 'agent'; text: string; at: number };
/** What was said in each chat on another computer while this window is open: what you sent and each answer that came. */
const threads = new Map<string, Msg[]>();

function useThread(chat?: RemoteChat) {
  const key = chat ? chat.peerId + ':' + chat.id : '';
  const [, bump] = useState(0);
  const list = key ? threads.get(key) ?? threads.set(key, []).get(key)! : [];
  useEffect(() => {
    if (!key || !chat?.answer) return;
    const t = threads.get(key)!;
    const lastAgent = [...t].reverse().find((m) => m.from === 'agent');
    if (lastAgent?.text === chat.answer) return;
    t.push({ from: 'agent', text: chat.answer, at: Date.now() });
    bump((n) => n + 1);
  }, [key, chat?.answer]);
  const add = (text: string) => {
    if (!key) return;
    threads.get(key)!.push({ from: 'you', text, at: Date.now() });
    bump((n) => n + 1);
  };
  return { list, add };
}

const clock = (t: number) => new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

/** A chat that runs on another computer, in the main area like any chat: what was said, and a box to write the next message. */
export function RemoteChatPane({ chat, top, onClose }: { chat?: RemoteChat; top?: ReactNode; onClose: () => void }) {
  const message = useUnsent(`remote:${chat?.peerId}:${chat?.id}`);
  const { text: draft, setText: setDraft, sending } = message;
  useDictationEnds();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const thread = useThread(chat);
  const end = useRef<HTMLDivElement>(null);
  const box = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    end.current?.scrollIntoView({ block: 'end' });
  }, [thread.list.length, chat?.status, chat?.question?.id]);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = Math.min(220, el.scrollHeight) + 'px';
  }, [draft]);

  const answer = async (choice: number) => {
    if (!chat?.question || busy) return;
    setBusy(true);
    setError('');
    try {
      await hub.remoteChatAnswer(chat.peerId, chat.id, chat.question.id, choice);
    } catch (e) {
      setError(errorText(e));
    } finally { setBusy(false); }
  };

  const say = async (text: string) => {
    if (!chat) return;
    await hub.remoteChatAction(chat.peerId, chat.id, 'say', text);
    thread.add(text);
  };

  const act = async (action: RemoteChatAction) => {
    if (!chat || busy) return;
    if (action === 'say') {
      setError('');
      box.current?.focus();
      await message
        .send(say)
        // The text is in the box again, with the reason under it.
        .catch(() => {});
      return;
    }
    setBusy(true);
    setError('');
    try {
      await hub.remoteChatAction(chat.peerId, chat.id, action);
      if (action === 'close') onClose();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  if (!chat)
    return (
      <section className="rc-pane">
        <header className="rc-head">
          <div className="rc-title"><strong>Chat on another computer</strong></div>
          <button className="icon-btn subtle" onClick={onClose} aria-label="Close" title="Back">×</button>
        </header>
        {top}
        <div className="rc-thread"><p className="rc-gone">This chat is not available any more. It may have closed, or the other computer is not reachable right now.</p></div>
      </section>
    );

  const working = chat.status === 'working' || chat.status === 'starting';
  const needs = chat.status === 'waiting' || chat.hostApproval;
  return (
    <section className="rc-pane">
      <header className="rc-head">
        <div className="rc-title">
          <AgentBadge agent={chat.agent} />
          <strong className="truncate">{chat.name}</strong>
          <span className={`rc-where s-${chat.status}`}>
            <span className="rc-dot" aria-hidden="true" />
            Running on {chat.peerName}
          </span>
        </div>
        <div className="rc-actions">
          <button className="btn ghost small" disabled={busy || chat.status !== 'working'} onClick={() => void act('stop')}>Stop step</button>
          {!chat.team && <ConfirmButton label="Close chat" confirmLabel={`Close on ${chat.peerName}?`} danger disabled={busy} onConfirm={() => void act('close')} />}
          <button className="icon-btn subtle rc-x" onClick={onClose} aria-label="Back to your chats" title="Back to your chats">
            <svg width="11" height="11" viewBox="0 0 12 12"><path d="M2.5 2.5l7 7M9.5 2.5l-7 7" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" /></svg>
          </button>
        </div>
      </header>
      {top}

      <div className="rc-thread" role="log" aria-live="polite">
        <div className="rc-inner">
          {!thread.list.length && <p className="rc-gone">No answer yet. Write below; it runs on {chat.peerName} and the answers show here.</p>}
          {thread.list.map((m, i) =>
            m.from === 'you' ? (
              <div key={i} className="rc-msg you">
                <div className="rc-bubble">{m.text}</div>
                <span className="rc-meta">You · {clock(m.at)}</span>
              </div>
            ) : (
              <div key={i} className="rc-msg agent">
                <span className="rc-meta"><AgentBadge agent={chat.agent} compact /> {clock(m.at)}</span>
                <div className="rc-text">{m.text}</div>
              </div>
            ),
          )}
          {chat.hostApproval && (
            <div className="rc-card warn">It waits for an approval on {chat.peerName}. Answer it there, or in Telegram if that is set up.</div>
          )}
          {chat.question && !chat.hostApproval && (
            <div key={chat.question.id} className="rc-card ask">
              <div className="rc-q">{chat.question.text}</div>
              <div className="rc-choices">
                {chat.question.choices.map((label, i) => (
                  <button type="button" className="btn" disabled={busy} key={i} onClick={() => void answer(i + 1)}>
                    <span className="rc-n">{i + 1}</span>{label}
                  </button>
                ))}
              </div>
            </div>
          )}
          {chat.status === 'waiting' && !chat.hostApproval && !chat.question && (
            <div className="rc-card warn">{chat.reason || 'It needs an answer.'} Answer it on {chat.peerName}: a message from here waits in its queue.</div>
          )}
          {working && (
            <div className="rc-working"><span className="rc-pulse" aria-hidden="true" />{chat.reason || 'Working…'}</div>
          )}
          {chat.status === 'error' && <div className="rc-card err">{chat.reason || 'It stopped with an error.'}</div>}
          <div ref={end} />
        </div>
      </div>

      <footer className="rc-compose">
        <UnsentFailed message={message} how={say} />
        <div className="rc-box">
          <textarea
            ref={box}
            autoFocus
            rows={1}
            maxLength={20000}
            placeholder={`Message to ${chat.name} on ${chat.peerName}`}
            value={draft}
            disabled={busy}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                void act('say');
              }
            }}
          />
          <button
            className="rc-mic"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => dictateInto(box.current)}
            aria-label="Dictate"
            title="Dictate: speak, then click again; the text goes into this box"
          >
            <svg width="15" height="15" viewBox="0 0 16 16" aria-hidden="true">
              <rect x="5.5" y="1.5" width="5" height="8.5" rx="2.5" fill="none" stroke="currentColor" strokeWidth="1.4" />
              <path d="M3 7.5a5 5 0 0 0 10 0M8 12.5v2.2" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
            </svg>
          </button>
          <button className="rc-send" disabled={busy || !!sending || !draft.trim()} onClick={() => void act('say')} aria-label="Send" title="Send (Enter)">
            <svg width="14" height="14" viewBox="0 0 16 16"><path d="M8 13V3M3.5 7.5L8 3l4.5 4.5" stroke="currentColor" strokeWidth="1.8" fill="none" strokeLinecap="round" strokeLinejoin="round" /></svg>
          </button>
        </div>
        <div className="rc-hint">
          {error || message.error ? <span className="form-error">{error || message.error}</span> : <span>{sending ? `Sending to ${chat.peerName}: ${firstLine(sending, 60)}` : needs ? 'It needs you first; your message waits in its queue.' : working ? 'Sent when it is ready.' : 'Enter sends, Shift+Enter makes a new line.'}</span>}
          {chat.queued > 0 && <span>{chat.queued} queued{chat.paused ? ', queue paused' : ''}</span>}
        </div>
      </footer>
    </section>
  );
}
