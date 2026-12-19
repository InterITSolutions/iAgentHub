import { useState } from 'react';
import type { RemoteChat, RemoteChatAction } from '../shared/types';
import { AgentBadge } from './Agents';
import { errorText, hub } from './api';
import { Modal } from './Modals';
import { ConfirmButton } from './ui';
import './remoteChat.css';

function status(chat: RemoteChat) {
  if (chat.hostApproval) return 'Waits for approval on ' + chat.peerName;
  const label = { starting: 'Starting', working: 'Working', waiting: 'Needs you', idle: 'Ready', error: 'Error', ended: 'Ended' }[chat.status];
  return chat.reason ? `${label} · ${chat.reason}` : label;
}

export function RemoteRow({ chat, onOpen }: { chat: RemoteChat; onOpen: () => void }) {
  return (
    <button className={`row s-${chat.status}`} onClick={onOpen} title={status(chat)}>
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

export function RemoteChatModal({ chat, onClose }: { chat?: RemoteChat; onClose: () => void }) {
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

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

  const act = async (action: RemoteChatAction) => {
    if (!chat || busy) return;
    setBusy(true);
    setError('');
    try {
      await hub.remoteChatAction(chat.peerId, chat.id, action, action === 'say' ? draft : undefined);
      if (action === 'say') setDraft('');
      if (action === 'close') onClose();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title={chat ? chat.name : 'Remote chat'} onClose={onClose} wide>
      <div className="form remote-chat">
        {!chat ? (
          <p>Chat unavailable. It may have closed, lost its connection or stopped sharing.</p>
        ) : (
          <>
            <div className="folder-row">
              <AgentBadge agent={chat.agent} />
              <strong>Running on {chat.peerName}</strong>
            </div>
            <div role="status" className={chat.status === 'waiting' || chat.status === 'error' ? 'warn' : 'set-desc'}>
              {status(chat)}
              {chat.status === 'waiting' && !chat.hostApproval && !chat.question && <div>Answer on {chat.peerName}. Queued messages cannot approve requests.</div>}
            </div>
            {chat.question && !chat.hostApproval && (
              <div key={chat.question.id} className="field remote-choices">
                <span>Agent question on {chat.peerName}</span>
                <div className="remote-answer">{chat.question.text}</div>
                {chat.question.choices.map((label, i) => (
                  <button type="button" className="btn" disabled={busy} key={i} onClick={() => void answer(i + 1)}>
                    {i + 1}. {label}
                  </button>
                ))}
              </div>
            )}
            {!chat.hostApproval && (
              <div className="field">
                <span>Last answer</span>
                <div className="remote-answer">{chat.answer || 'No answer yet.'}</div>
              </div>
            )}
            <label className="field">
              <span>Message{chat.queued > 0 && ` · ${chat.queued} queued`}{chat.paused && ' · Queue paused'}</span>
              <textarea
                autoFocus
                rows={3}
                maxLength={20000}
                placeholder="Sent when the agent is ready"
                value={draft}
                disabled={busy}
                onChange={(e) => setDraft(e.target.value)}
                onKeyDown={(e) => {
                  if ((e.ctrlKey || e.metaKey) && e.key === 'Enter' && draft.trim()) {
                    e.preventDefault();
                    void act('say');
                  }
                }}
              />
            </label>
            <div className="form-actions">
              <ConfirmButton label="Close chat" confirmLabel={`Close on ${chat.peerName}?`} danger disabled={busy} onConfirm={() => void act('close')} />
              <button className="btn ghost" disabled={busy || chat.status !== 'working'} onClick={() => void act('stop')}>Stop step</button>
              <button className="btn primary" disabled={busy || !draft.trim()} onClick={() => void act('say')}>Queue message</button>
            </div>
          </>
        )}
        {error && <p className="form-error">{error}</p>}
      </div>
    </Modal>
  );
}
