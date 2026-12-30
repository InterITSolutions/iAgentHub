import { useEffect, useState } from 'react';
import { AGENT_LABEL, asAgent } from '../shared/agents';
import type { CrossCheck, CrossCheckBy, HubSession, TeamModel } from '../shared/types';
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

/** Who checks: Auto, or an agent with its default model or one of its models, or an own LLM. */
export function CheckerSelect({ value, first, onChange, label }: { value?: CrossCheckBy; /** What the empty choice says. */ first: string; onChange: (by: CrossCheckBy | null) => void; label: string }) {
  const [models, setModels] = useState<TeamModel[]>([]);
  useEffect(() => {
    let on = true;
    void hub.teamModels().then((m) => on && setModels(m)).catch(() => {});
    return () => {
      on = false;
    };
  }, []);
  const idOf = (b: { agent: string; model?: string }) => `${b.agent}|${b.model ?? ''}`;
  // Each agent with its default model first, then the ones that can be chosen.
  const list: { agent: CrossCheckBy['agent']; model: string; label: string }[] = [
    { agent: 'claude', model: '', label: 'Claude (its default model)' },
    ...models.filter((m) => m.agent !== 'claude' || m.model),
  ];
  const now = value && value.agent !== 'auto' ? idOf(value) : value ? 'auto' : '';
  const known = !now || now === 'auto' || list.some((m) => idOf(m) === now);
  return (
    <select
      className="xc-select"
      aria-label={label}
      value={now}
      onChange={(e) => {
        const v = e.target.value;
        if (!v) return onChange(null);
        if (v === 'auto') return onChange({ agent: 'auto' });
        const i = v.indexOf('|');
        onChange({ agent: v.slice(0, i) as CrossCheckBy['agent'], model: v.slice(i + 1) || undefined });
      }}
    >
      <option value="">{first}</option>
      {first !== AUTO && <option value="auto">{AUTO}</option>}
      {list.map((m) => (
        <option key={idOf(m)} value={idOf(m)}>
          {m.label}
        </option>
      ))}
      {!known && <option value={now}>Not on this computer any more</option>}
    </select>
  );
}
export const AUTO = 'Auto: another agent';

/** In the menu of a chat: who checks its changes. */
export function ChatChecker({ id, onError }: { id: string; onError: (m: string) => void }) {
  const [all, setAll] = useState<Record<string, CrossCheckBy> | null>(null);
  useEffect(() => {
    let on = true;
    void hub.crossCheckChats().then((x) => on && setAll(x)).catch(() => {});
    return () => {
      on = false;
    };
  }, []);
  if (!all) return null;
  return (
    <label className="group-menu-check" title="Who checks this chat's changes before a push, a release or a deploy">
      <span>Cross-check by</span>
      <CheckerSelect value={all[id]} first="As in Settings" label="Who checks this chat" onChange={(by) => void hub.setCrossCheckChat(id, by).then(setAll).catch((e) => onError(errorText(e)))} />
    </label>
  );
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
  const by = mine.by || agentName(mine.reviewerAgent);
  const anyway = () => void hub.crossCheckAnyway(s.id, mine.ref).catch((e) => onError(errorText(e)));
  return (
    <div className={`xc-bar ${mine.status}`} role="status">
      <XcMark state={mine.status} />
      <span>
        {mine.status === 'checking' && mine.ask && (
          <>
            <b>Cross-check: who checks?</b> {mine.ask.text}{' '}
            {mine.ask.until ? `Without an answer until ${new Date(mine.ask.until).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })} the agent with the most of its limit left does it.` : 'It waits for your answer.'}
          </>
        )}
        {mine.status === 'checking' && !mine.ask && (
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
      {mine.status === 'checking' && <Chooser c={mine} onError={onError} />}
      {mine.status !== 'passed' && (
        <button className="btn small" onClick={anyway} title={mine.status === 'held' ? `Let this chat do ${mine.what} itself this once` : `Let ${mine.what} go out without waiting for the check`}>
          {mine.status === 'held' ? 'Let it' : 'Push anyway'}
        </button>
      )}
    </div>
  );
}

/** Buttons while iAgentHub asks who checks; else a small list to give a running check to somebody else. */
function Chooser({ c, onError }: { c: CrossCheck; onError: (m: string) => void }) {
  const [keep, setKeep] = useState(false);
  useEffect(() => setKeep(false), [c.ref]);
  const options = (c.options ?? []).filter((o) => o.id !== 'anyway');
  const choose = (id: string) => void hub.crossCheckChoose(c.author, c.ref, id, keep).catch((e) => onError(errorText(e)));
  if (!options.length) return null;
  if (!c.ask)
    return (
      <select className="xc-select" aria-label="Let another agent check" value="" onChange={(e) => e.target.value && choose(e.target.value)} title="Stops this check and gives it to another agent. Its answer counts the same.">
        <option value="">Let another check…</option>
        {options.map((o) => (
          <option key={o.id} value={o.id}>
            {o.label}
          </option>
        ))}
      </select>
    );
  return (
    <span className="xc-choices">
      {options.map((o) => (
        <button key={o.id} type="button" className="btn small" onClick={() => choose(o.id)}>
          {o.label}
        </button>
      ))}
      <label className="xc-keep">
        <input type="checkbox" checked={keep} onChange={(e) => setKeep(e.target.checked)} /> Remember for this chat
      </label>
    </span>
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
