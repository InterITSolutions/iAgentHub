import { useEffect, useState } from 'react';
import type { HubSession, SharedChat } from '../shared/types';
import { errorText, hub, isMac } from './api';
import './sharedchat.css';

type To = 'claude' | 'codex' | 'both';

/** Above the terminal of an instance in a shared chat: who is in it, and one box to write to Claude, Codex or both. */
export function SharedChatBar({
  chat,
  s,
  sessions,
  onSideBySide,
  onSelect,
  onError,
}: {
  chat: SharedChat;
  s: HubSession;
  sessions: HubSession[];
  onSideBySide: (ids: string[]) => void;
  onSelect: (id: string) => void;
  onError: (m: string) => void;
}) {
  const members = chat.members.map((m) => sessions.find((x) => x.id === m)).filter((x): x is HubSession => !!x);
  const [to, setTo] = useState<To>((s.agent ?? 'claude') as To);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => setTo((s.agent ?? 'claude') as To), [s.id]);
  const other = members.find((m) => m.id !== s.id);
  const send = async () => {
    if (!text.trim() || busy) return;
    setBusy(true);
    try {
      await hub.chatSay(chat.id, to, text);
      setText('');
    } catch (e) {
      onError(errorText(e));
    }
    setBusy(false);
  };
  return (
    <div className="shared-chat">
      <div className="shared-chat-top">
        <span className="shared-chat-who">
          Shared chat with{' '}
          {other ? (
            <button className="link-btn" onClick={() => onSelect(other.id)} title="Open its terminal">
              {other.agent === 'codex' ? 'Codex' : 'Claude'}
            </button>
          ) : (
            'nobody else'
          )}
          {other && !other.alive && <span className="muted"> (closed)</span>}
        </span>
        <span className="muted small">Each keeps its own conversation; iAgentHub tells each what the other said.</span>
        <span className="shared-chat-space" />
        {members.length > 1 && (
          <button className="btn small ghost" onClick={() => onSideBySide(members.map((m) => m.id))}>
            Side by side
          </button>
        )}
        <button className="btn small ghost" onClick={() => void hub.chatLeave(s.id).catch((e) => onError(errorText(e)))} title="This instance goes on alone">
          Leave
        </button>
      </div>
      <div className="shared-chat-input">
        <div className="segmented small" role="radiogroup" aria-label="Write to">
          {(
            [
              ['claude', 'Claude'],
              ['codex', 'Codex'],
              ['both', 'Both'],
            ] as const
          ).map(([k, l]) => (
            <button key={k} type="button" role="radio" aria-checked={to === k} className={to === k ? 'on' : ''} onClick={() => setTo(k)}>
              {l}
            </button>
          ))}
        </div>
        <textarea
          rows={1}
          value={text}
          placeholder={to === 'both' ? 'Ask both. They work in the same folder: let one change files at a time.' : `Write to ${to === 'codex' ? 'Codex' : 'Claude'}; it also hears what the other said.`}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
              e.preventDefault();
              void send();
            }
          }}
        />
        <button className="btn small primary" disabled={!text.trim() || busy} onClick={() => void send()} title={`${isMac ? '⌘' : 'Ctrl'}+Enter`}>
          Send
        </button>
      </div>
    </div>
  );
}
