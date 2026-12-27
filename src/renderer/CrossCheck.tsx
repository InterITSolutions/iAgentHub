import { useEffect, useState } from 'react';
import { AGENT_LABEL, asAgent } from '../shared/agents';
import type { CrossCheck, HubSession } from '../shared/types';
import { errorText, hub } from './api';
import { displayName } from './util';
import './crosscheck.css';

/** The checks of the chats' changes before they go out (Cross-check), kept up to date. */
export function useCrossChecks(): CrossCheck[] {
  const [list, setList] = useState<CrossCheck[]>([]);
  useEffect(() => {
    void hub
      .crossChecks()
      .then(setList)
      .catch(() => {});
    return hub.onCrossChecks(setList);
  }, []);
  return list;
}

const agentName = (a: string) => AGENT_LABEL[asAgent(a)];
/** A check that passed stays shown this long. */
const SHOW_PASSED_MS = 2 * 60_000;

function changesText(c: CrossCheck): string {
  const n = c.commits;
  return [n ? `${n} commit${n === 1 ? '' : 's'}` : '', c.uncommitted ? 'changes not committed yet' : ''].filter(Boolean).join(' and ');
}

/** Above the terminal: the check of this chat's changes, or, in the checking chat, whose changes it checks. */
export function CrossCheckBar({ s, checks, sessions, onSelect, onError }: { s: HubSession; checks: CrossCheck[]; sessions: HubSession[]; onSelect: (id: string) => void; onError: (m: string) => void }) {
  const [, tick] = useState(0);
  const mine = checks.find((c) => c.author === s.id);
  const passedLately = mine?.status === 'passed' && Date.now() - mine.at < SHOW_PASSED_MS;
  useEffect(() => {
    if (!passedLately) return;
    const t = setTimeout(() => tick((n) => n + 1), SHOW_PASSED_MS);
    return () => clearTimeout(t);
  }, [passedLately, mine?.at]);

  if (s.reviewerOf) {
    const author = sessions.find((x) => x.id === s.reviewerOf);
    const c = checks.find((x) => x.author === s.reviewerOf && x.reviewer === s.id);
    return (
      <div className="xc-bar reviewer" role="status">
        <XcMark state={c?.status ?? 'checking'} />
        <span>
          Cross-check of <b>{author ? displayName(author) : 'another chat'}</b>
          {c ? ` before ${c.what}` : ''}. It only reads; what it finds goes back to that chat.
        </span>
        {author && (
          <button className="btn small ghost" onClick={() => onSelect(author.id)}>
            Show that chat
          </button>
        )}
      </div>
    );
  }
  if (!mine || !(mine.status === 'checking' || mine.status === 'failed' || mine.status === 'held' || passedLately)) return null;
  const by = agentName(mine.reviewerAgent);
  const anyway = () => void hub.crossCheckAnyway(s.id).catch((e) => onError(errorText(e)));
  return (
    <div className={`xc-bar ${mine.status}`} role="status">
      <XcMark state={mine.status} />
      <span>
        {mine.status === 'checking' && (
          <>
            <b>Cross-check:</b> {by} checks the latest changes ({changesText(mine)}) before {mine.what}. {agentName(s.agent ?? 'claude')} waits for it.
          </>
        )}
        {mine.status === 'failed' && (
          <>
            <b>Cross-check found problems</b> before {mine.what}. {agentName(s.agent ?? 'claude')} got the list and fixes them; then only the fixes are checked.
          </>
        )}
        {mine.status === 'held' && (
          <>
            <b>{s.team ? 'The manager sends the work out.' : 'The chat that opened this one sends the work out.'}</b> This chat wanted to do {mine.what} itself and was told to report instead.
          </>
        )}
        {mine.status === 'passed' && (
          <>
            <b>Cross-check passed.</b> {by} found nothing to fix before {mine.what}.
          </>
        )}
      </span>
      {mine.reviewer && (
        <button className="btn small ghost" onClick={() => onSelect(mine.reviewer!)}>
          Show the check
        </button>
      )}
      {mine.status !== 'passed' && (
        <button className="btn small" onClick={anyway} title={mine.status === 'held' ? `Let this chat do ${mine.what} itself this once` : `Let ${mine.what} go out without waiting for the check`}>
          {mine.status === 'held' ? 'Let it' : 'Push anyway'}
        </button>
      )}
    </div>
  );
}

function XcMark({ state }: { state: CrossCheck['status'] }) {
  return (
    <svg className={`xc-mark ${state}`} width="18" height="18" viewBox="0 0 18 18" aria-hidden="true">
      <circle cx="6.5" cy="9" r="4.6" fill="none" stroke="currentColor" strokeWidth="1.4" />
      <circle cx="11.5" cy="9" r="4.6" fill="none" stroke="currentColor" strokeWidth="1.4" opacity="0.6" />
      {state === 'passed' && <path d="M6.6 9.2 8.4 11l3.2-3.6" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />}
      {state === 'failed' && <path d="M9 6.2v3.4M9 11.6v.2" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />}
    </svg>
  );
}
