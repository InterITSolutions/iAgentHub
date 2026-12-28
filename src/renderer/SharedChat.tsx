import { useEffect, useState } from 'react';
import type { AgentKind, HubSession, SharedChat } from '../shared/types';
import { AGENT_KINDS, AGENT_LABEL, asAgent } from '../shared/agents';
import { errorText, hub, isMac } from './api';
import { useDictationEnds, useUnsent } from './Dictation';
import './sharedchat.css';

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
  onJoin?: (agent: AgentKind) => Promise<boolean>;
}) {
  const members = chat.members.map((m) => sessions.find((x) => x.id === m)).filter((x): x is HubSession => !!x);
  const mine = asAgent(s.agent);
  const [to, setTo] = useState<AgentKind[]>([mine]);
  const [joining, setJoining] = useState<AgentKind | null>(null);
  const [text, setText] = useUnsent(`shared:${s.id}`);
  useDictationEnds();
  const [busy, setBusy] = useState(false);
  useEffect(() => setTo([mine]), [s.id, mine]);
  const others = members.filter((m) => m.id !== s.id);
  const inChat = AGENT_KINDS.filter((a) => members.some((m) => asAgent(m.agent) === a));
  const chosen = to.filter((a) => inChat.includes(a));
  // An agent that just joined is chosen as soon as it is in the chat.
  useEffect(() => {
    if (joining && inChat.includes(joining)) {
      setTo((t) => (t.includes(joining) ? t : [...t, joining]));
      setJoining(null);
    }
  }, [joining, inChat.join()]);
  const toggle = (a: AgentKind) => setTo((t) => (t.includes(a) ? (t.length > 1 ? t.filter((x) => x !== a) : t) : [...t, a]));
  const everyone = inChat.length > 1 && chosen.length === inChat.length;
  const names = (l: AgentKind[]) => l.map((a) => AGENT_LABEL[a]).join(l.length > 2 ? ', ' : ' and ');
  const send = async () => {
    if (!text.trim() || busy || !chosen.length) return;
    setBusy(true);
    try {
      await hub.chatSay(chat.id, everyone ? 'all' : chosen, text);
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
        <div className="shared-chat-to" role="group" aria-label="Write to">
          {AGENT_KINDS.map((a) =>
            inChat.includes(a) ? (
              <button
                key={a}
                type="button"
                aria-pressed={chosen.includes(a)}
                className={chosen.includes(a) ? 'on' : ''}
                onClick={() => toggle(a)}
                title={chosen.includes(a) ? `${AGENT_LABEL[a]} gets the message. Click to leave it out.` : `Click so ${AGENT_LABEL[a]} gets the message too.`}
              >
                {AGENT_LABEL[a]}
              </button>
            ) : onJoin ? (
              <button
                key={a}
                type="button"
                aria-pressed={false}
                className={joining === a ? 'joining' : ''}
                disabled={joining === a}
                onClick={() => {
                  setJoining(a);
                  void onJoin(a).then((ok) => !ok && setJoining(null));
                }}
                title={`${AGENT_LABEL[a]} is not in this shared chat yet. Click and it joins, hears what was said so far and gets your message.`}
              >
                {AGENT_LABEL[a]}
              </button>
            ) : null,
          )}
          {inChat.length > 2 && (
            <button type="button" className="all" onClick={() => setTo(inChat)} title="All of them get the message">
              All
            </button>
          )}
        </div>
        <textarea
          rows={1}
          value={text}
          placeholder={
            chosen.length > 1
              ? `Ask ${everyone && inChat.length > 2 ? 'all of them' : names(chosen)}. They work in the same folder: let one change files at a time.`
              : `Write to ${AGENT_LABEL[chosen[0] ?? mine]}; it also hears what the others said.`
          }
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
              e.preventDefault();
              void send();
            }
          }}
        />
        <button className="btn small primary" disabled={!text.trim() || busy || !chosen.length} onClick={() => void send()} title={`${isMac ? '⌘' : 'Ctrl'}+Enter`}>
          Send
        </button>
      </div>
    </div>
  );
}
