import { useEffect, useState } from 'react';
import type { AgentKind, HubSession, SharedChat } from '../shared/types';
import { AGENT_KINDS, AGENT_LABEL, asAgent } from '../shared/agents';
import { errorText, hub, isMac } from './api';
import './sharedchat.css';

type To = AgentKind | 'all';

/** Above the terminal of an instance in a shared chat: who is in it, and one box to write to one agent or all of them. */
export function SharedChatBar({
  chat,
  s,
  sessions,
  onSideBySide,
  onSelect,
  onError,
  onJoin,
}: {
  chat: SharedChat;
  s: HubSession;
  sessions: HubSession[];
  onSideBySide: (ids: string[]) => void;
  onSelect: (id: string) => void;
  onError: (m: string) => void;
  /** Brings one more agent into this shared chat. */
  onJoin?: (agent: AgentKind) => void;
}) {
  const members = chat.members.map((m) => sessions.find((x) => x.id === m)).filter((x): x is HubSession => !!x);
  const mine = asAgent(s.agent);
  const [to, setTo] = useState<To>(mine);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => setTo(mine), [s.id, mine]);
  const others = members.filter((m) => m.id !== s.id);
  const inChat = [...new Set(members.map((m) => asAgent(m.agent)))];
  const missing = AGENT_KINDS.filter((a) => !inChat.includes(a));
  const choices: [To, string][] = [...inChat.map((a) => [a, AGENT_LABEL[a]] as [To, string]), ['all', inChat.length > 2 ? 'All' : 'Both']];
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
          {others.length
            ? others.map((o, i) => (
                <span key={o.id}>
                  {i > 0 && (i === others.length - 1 ? ' and ' : ', ')}
                  <button className="link-btn" onClick={() => onSelect(o.id)} title="Open its terminal">
                    {AGENT_LABEL[asAgent(o.agent)]}
                  </button>
                  {!o.alive && <span className="muted"> (closed)</span>}
                </span>
              ))
            : 'nobody else'}
        </span>
        <span className="muted small">Each keeps its own conversation; iAgentHub tells each what the others said.</span>
        <span className="shared-chat-space" />
        {onJoin &&
          missing.map((a) => (
            <button key={a} className="btn small ghost" onClick={() => onJoin(a)} title={`${AGENT_LABEL[a]} joins this shared chat and is told what was said so far`}>
              + {AGENT_LABEL[a]}
            </button>
          ))}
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
          {choices.map(([k, l]) => (
            <button key={k} type="button" role="radio" aria-checked={to === k} className={to === k ? 'on' : ''} onClick={() => setTo(k)}>
              {l}
            </button>
          ))}
        </div>
        <textarea
          rows={1}
          value={text}
          placeholder={
            to === 'all'
              ? `Ask ${inChat.length > 2 ? 'all of them' : 'both'}. They work in the same folder: let one change files at a time.`
              : `Write to ${AGENT_LABEL[to]}; it also hears what the others said.`
          }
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
