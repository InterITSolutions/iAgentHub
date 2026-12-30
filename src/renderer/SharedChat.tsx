import { useEffect, useState } from 'react';
import type { AgentKind, HubSession, SharedChat } from '../shared/types';
import { AGENT_KINDS, AGENT_LABEL, asAgent } from '../shared/agents';
import { errorText, hub, isMac } from './api';
import { useDictationEnds } from './Dictation';
import { useUnsent } from './unsent';
import { UnsentFailed } from './UnsentFailed';
import './sharedchat.css';

/** Who a message that was not sent yet is for, by shared chat and the chat it was written in. */
const recipients = new Map<string, AgentKind[]>();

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
  const key = `shared:${chat.id}:${s.id}`;
  const message = useUnsent(key);
  const { text, setText, sending } = message;
  const [to, setTo] = useState<AgentKind[]>(() => ((text || sending) && recipients.get(key)) || [mine]);
  useEffect(() => {
    if (text) recipients.set(key, to);
    else if (!sending) recipients.delete(key);
  }, [key, text, sending, to]);
  const [joining, setJoining] = useState<AgentKind | null>(null);
  useDictationEnds();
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
  // Exactly these chats: tried again later, it must not go to one that joined since, also not to a new one of the same
  // agent. One that is closed is left out of "everyone".
  const chosenChats = members.filter((m) => chosen.includes(asAgent(m.agent)));
  const open = chosenChats.filter((m) => m.alive);
  const chats = (everyone && open.length ? open : chosenChats).map((m) => m.id);
  const say = (t: string) => hub.chatSay(chat.id, { chats }, t);
  const send = async () => {
    if (!chosen.length) return;
    // Not sent: the text is in the box again, for the same agents.
    recipients.set(key, to);
    await message.send(say, names(chosen)).catch((e) => onError(errorText(e)));
  };
  return (
    <div className="shared-chat">
      <UnsentFailed message={message} />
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
                // The one on its way comes back for the same agents when it does not go.
                disabled={!!sending}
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
            <button type="button" className="all" disabled={!!sending} onClick={() => setTo(inChat)} title="All of them get the message">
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
        <button className="btn small primary" disabled={!text.trim() || !!sending || !chosen.length} onClick={() => void send()} title={`${isMac ? '⌘' : 'Ctrl'}+Enter`}>
          {sending ? 'Sending…' : 'Send'}
        </button>
      </div>
    </div>
  );
}
