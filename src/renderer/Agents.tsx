import { AUTO, CheckerSelect } from './CrossCheck';
import { useEffect, useRef, useState } from 'react';
import type { AgentKind, CodexState, Prefs, ToolState } from '../shared/types';
import { errorText, hub } from './api';
import { CodexUpdateButton, useCodexUpdates } from './Extras';
import { Toggle } from './ui';
import { cleanRouterPrefs, ROUTER_TASK_KEYS, ROUTER_TASKS } from '../shared/router';
import { AGENT_KINDS, AGENT_LABEL, AGENT_MAKER, AGENT_NAME, AGENT_SHORT, asAgent } from '../shared/agents';
import { llmModel, ownLlmOf, useLlms } from './OwnLlm';

export { AGENT_LABEL };

/** Small tag that tells which agent runs in an instance or wrote a conversation. */
export function AgentBadge({ agent, compact, reason }: { agent?: AgentKind; compact?: boolean; reason?: string }) {
  const a = asAgent(agent);
  return (
    <span className={`agent-badge ag-${a} ${compact ? 'compact' : ''}`} title={reason || AGENT_MAKER[a]}>
      {compact ? AGENT_SHORT[a] : AGENT_LABEL[a]}
    </span>
  );
}

/**
 * Which agents a feature is for, as a check box each, with a note on what turning on an agent without hooks
 * (Codex) means.
 */
export function AgentScope({ value, onChange, codexNote, geminiNote }: { value: AgentKind[]; onChange: (v: AgentKind[]) => void; codexNote?: string; geminiNote?: string }) {
  const has = (a: AgentKind) => value.includes(a);
  const set = (a: AgentKind, on: boolean) => onChange(AGENT_KINDS.filter((x) => (x === a ? on : has(x))));
  return (
    <div className="agent-scope">
      {AGENT_KINDS.map((a) => (
        <label key={a} className={`agent-scope-row ${has(a) ? 'on' : ''}`}>
          <input type="checkbox" checked={has(a)} onChange={(e) => set(a, e.target.checked)} />
          <AgentBadge agent={a} />
          <span>{AGENT_NAME[a]}</span>
        </label>
      ))}
      {has('codex') && codexNote && <p className="agent-scope-note">{codexNote}</p>}
      {has('gemini') && geminiNote && <p className="agent-scope-note">{geminiNote}</p>}
      {!value.length && <p className="agent-scope-note">Turned off for all of them.</p>}
    </div>
  );
}

/** One button per agent. Codex and Gemini say when they are not installed yet. */
export function AgentPicker({ value, onChange, codex, remote, auto }: {
  remote?: boolean; value: AgentKind; onChange: (a: AgentKind) => void; codex?: CodexState | null;
  auto?: { selected: boolean; choose: () => void };
}) {
  const [gemini] = useGeminiState();
  const st: Partial<Record<AgentKind, CodexState | null | undefined>> = { codex, gemini };
  return (
    <div className="segmented agent-picker" role="radiogroup" aria-label="Agent">
      {!remote && auto && (
        <button type="button" role="radio" aria-checked={auto.selected} className={auto.selected ? 'on' : ''} onClick={auto.choose}>Auto</button>
      )}
      {AGENT_KINDS.map((a) => {
        const selected = value === a && (remote || !auto?.selected);
        const missing = !remote && a !== 'claude' && !!st[a] && !st[a]!.installed;
        return (
          <button
            key={a}
            type="button"
            role="radio"
            aria-checked={selected}
            className={selected ? 'on' : ''}
            onClick={() => onChange(a)}
            title={missing ? `${AGENT_LABEL[a]} is not installed yet: Settings → Claude, Codex and Gemini` : AGENT_MAKER[a]}
          >
            <i className={`ag-dot ag-${a}`} />
            {AGENT_LABEL[a]}
            {missing && <small> not installed</small>}
          </button>
        );
      })}
    </div>
  );
}

function agentStateHook(read: () => Promise<CodexState>) {
  // Shared by every picker on screen: asked once, then again when one of them reloads.
  let cached: CodexState | null = null;
  let pending: Promise<CodexState> | null = null;
  const subs = new Set<(s: CodexState) => void>();
  const fetchNow = async () => {
    pending ??= read()
      .catch(() => ({ installed: false, canInstall: true, loggedIn: null }) as CodexState)
      .then((s) => {
        cached = s;
        pending = null;
        for (const f of subs) f(s);
        return s;
      });
    await pending;
  };
  return function useState_(): [CodexState | null, () => Promise<void>] {
    const [st, setSt] = useState<CodexState | null>(cached);
    useEffect(() => {
      subs.add(setSt);
      if (!cached) void fetchNow();
      return () => void subs.delete(setSt);
    }, []);
    return [st, fetchNow];
  };
}

export const useCodexState = agentStateHook(() => hub.codex());
/** The Antigravity CLI (agy), which runs Gemini. */
export const useGeminiState = agentStateHook(() => hub.gemini());

/** Settings → Claude, Codex and Gemini: which agent new instances use, and Codex and Gemini install and sign-in. */
export function AgentsPanel({ prefs, onPrefs }: { prefs: Prefs; onPrefs: (p: Partial<Prefs>) => void }) {
  const [codex, reload] = useCodexState();
  const [gemini, reloadGemini] = useGeminiState();
  const cu = useCodexUpdates();
  const llms = useLlms();
  const [claude, setClaude] = useState<ToolState | null>(null);
  const [busy, setBusy] = useState<'install' | 'login' | 'gemini-install' | 'gemini-login' | null>(null);
  const [error, setError] = useState('');
  const [log, setLog] = useState<string[]>([]);
  const logRef = useRef<HTMLPreElement>(null);

  useEffect(() => {
    void hub.tools().then((t) => setClaude(t.find((x) => x.key === 'claude') ?? null));
    return hub.onSetupLog((l) => !l.startsWith('CODE:') && setLog((x) => [...x.slice(-200), l]));
  }, []);
  useEffect(() => {
    logRef.current?.scrollTo({ top: logRef.current.scrollHeight });
  }, [log]);

  const act = async (what: 'install' | 'login' | 'gemini-install' | 'gemini-login') => {
    setBusy(what);
    setError('');
    setLog([]);
    try {
      if (what === 'install') await hub.installTool('codex');
      else if (what === 'login') await hub.codexLogin();
      else if (what === 'gemini-install') await hub.installTool('gemini');
      else await hub.geminiLogin();
    } catch (e) {
      setError(errorText(e));
    }
    setBusy(null);
    await (what.startsWith('gemini') ? reloadGemini() : reload());
  };

  const agent = prefs.defaultAgent ?? 'claude';
  const routing = cleanRouterPrefs(prefs.routerPreferences);

  return (
    <div className="setup">
      <p className="set-intro">
        Every instance runs one agent: Claude Code, OpenAI Codex or Google Gemini (in the Antigravity CLI). All of them show up in the same list, side by side, in Past
        conversations and in the plan usage at the top.
      </p>
      <div className="set-row">
        <div className="set-text">
          <div className="set-title">New instances start with</div>
          <div className="set-desc">You can still pick another one each time you start an instance.</div>
        </div>
        <div className="set-ctl">
          <AgentPicker value={agent} onChange={(a) => onPrefs({ defaultAgent: a, autoStart: false })} codex={codex}
            auto={{ selected: !!prefs.autoStart, choose: () => onPrefs({ autoStart: true }) }} />
        </div>
      </div>

      <h3 className="setup-h">Auto agent preferences</h3>
      <p className="set-desc">Auto checks sign-in and plan limits before using these preferences.</p>
      <table className="router-preferences">
        <thead><tr><th scope="col">Task</th><th scope="col">Preferred agent</th></tr></thead>
        <tbody>
          {ROUTER_TASK_KEYS.map((task) => (
            <tr key={task}>
              <th scope="row">{ROUTER_TASKS[task].label}</th>
              <td>
                <select aria-label={ROUTER_TASKS[task].label} value={routing[task] ?? ROUTER_TASKS[task].agent}
                  onChange={(e) => onPrefs({ routerPreferences: { [task]: e.target.value as AgentKind } })}>
                  {AGENT_KINDS.map((a) => <option key={a} value={a}>{AGENT_LABEL[a]}</option>)}
                </select>
              </td>
            </tr>
          ))}
        </tbody>
      </table>

      <h3 className="setup-h">Claude Code</h3>
      <div className={`tool-row ${claude?.installed ? 'ok' : 'missing'}`}>
        <span className="tool-dot" />
        <div className="tool-text">
          <div className="set-title">
            Claude Code {claude && (claude.installed ? <span className="badge ok">Installed</span> : <span className="badge warn">Missing</span>)}
          </div>
          <div className="set-desc">{claude?.installed ? `${claude.version}. Signs in with your Claude account the first time it starts.` : 'Install it in Settings → Programs.'}</div>
        </div>
      </div>
      <div className="set-row">
        <div className="set-text">
          <div className="set-title">Trust folders without asking</div>
          <div className="set-desc">
            When Claude or Gemini asks whether you trust a folder, iAgentHub answers Yes for you, and Codex starts with the folder trusted instead of asking. A
            trusted folder's own agent settings and hooks run, so turn this on only if you open folders you know.
          </div>
        </div>
        <div className="set-ctl">
          <Toggle checked={!!prefs.claudeTrust} onChange={(v) => onPrefs({ claudeTrust: v })} label="Trust folders without asking" />
        </div>
      </div>

      <h3 className="setup-h">OpenAI Codex</h3>
      {!codex && <p className="set-desc">Checking…</p>}
      {codex && !codex.installed && (
        <div className="tool-row missing">
          <span className="tool-dot" />
          <div className="tool-text">
            <div className="set-title">
              Codex CLI <span className="badge warn">Not installed</span>
            </div>
            <div className="set-desc">OpenAI's coding agent for the terminal. Installed with winget on Windows and Homebrew on Mac (npm if neither is there).</div>
          </div>
          <button className="btn small primary" disabled={!!busy} onClick={() => void act('install')}>
            {busy === 'install' ? 'Installing…' : 'Install'}
          </button>
        </div>
      )}
      {codex?.installed && (
        <>
          <div className="tool-row ok">
            <span className="tool-dot" />
            <div className="tool-text">
              <div className="set-title">
                Codex CLI <span className="badge ok">Installed</span>
              </div>
              <div className="set-desc">
                Version {codex.version}
                {cu?.available ? `. Codex ${cu.latest} is available.` : ''}
              </div>
            </div>
            {cu?.available && <CodexUpdateButton u={cu} onError={setError} />}
          </div>
          <div className={`tool-row ${codex.loggedIn ? 'ok' : 'missing'}`}>
            <span className="tool-dot" />
            <div className="tool-text">
              <div className="set-title">
                {codex.loggedIn ? 'Signed in' : 'Not signed in'} {codex.loggedIn ? <span className="badge ok">Ready</span> : <span className="badge warn">Sign in</span>}
              </div>
              <div className="set-desc">
                {codex.loggedIn
                  ? codex.how || 'Codex is signed in.'
                  : 'Sign in with your ChatGPT account. The OpenAI page opens in your browser; Codex keeps the sign-in itself, iAgentHub never sees it.'}
              </div>
            </div>
            {!codex.loggedIn && (
              <button className="btn small primary" disabled={!!busy} onClick={() => void act('login')}>
                {busy === 'login' ? 'Waiting for the browser…' : 'Sign in with ChatGPT'}
              </button>
            )}
          </div>
        </>
      )}
      <h4 className="set-sub">How Codex works here</h4>
      <ul className="set-list">
        <li>Status, task, last answer, title and token use come from Codex's own conversation files. iAgentHub reads them; it never changes Codex's settings or sign-in.</li>
        <li>Files Codex changes show up under Files, and it can open files and images in the editor, just like Claude. Server access stays with Claude Code, where iAgentHub can enforce its safety rules.</li>
        <li>A separate working copy is made with Git for Codex, the same way Claude Code makes one.</li>
        <li>Email: with Claude Code, iAgentHub adds your signature itself and asks you before anything is sent. Codex is told to add it and to show you every email first, but iAgentHub can not stop what Codex sends.</li>
      </ul>

      <h3 className="setup-h">Google Gemini</h3>
      {!gemini && <p className="set-desc">Checking…</p>}
      {gemini && !gemini.installed && (
        <div className="tool-row missing">
          <span className="tool-dot" />
          <div className="tool-text">
            <div className="set-title">
              Antigravity CLI <span className="badge warn">Not installed</span>
            </div>
            <div className="set-desc">
              Google's coding agent for the terminal (agy), which runs Gemini, Gemini 4 Neon included. Installed with Google's own installer; it keeps itself up to
              date.
            </div>
          </div>
          <button className="btn small primary" disabled={!!busy} onClick={() => void act('gemini-install')}>
            {busy === 'gemini-install' ? 'Installing…' : 'Install'}
          </button>
        </div>
      )}
      {gemini?.installed && (
        <>
          <div className="tool-row ok">
            <span className="tool-dot" />
            <div className="tool-text">
              <div className="set-title">
                Antigravity CLI <span className="badge ok">Installed</span>
              </div>
              <div className="set-desc">{gemini.version ? `Version ${gemini.version}. ` : ''}It updates itself.</div>
            </div>
          </div>
          <div className={`tool-row ${gemini.loggedIn ? 'ok' : 'missing'}`}>
            <span className="tool-dot" />
            <div className="tool-text">
              <div className="set-title">
                {gemini.loggedIn ? 'Signed in' : gemini.loggedIn === null ? 'Sign-in not known' : 'Not signed in'}{' '}
                {gemini.loggedIn ? <span className="badge ok">Ready</span> : <span className="badge warn">Sign in</span>}
              </div>
              <div className="set-desc">
                {gemini.loggedIn
                  ? gemini.how || 'Gemini is signed in.'
                  : 'Sign in with your Google account (Google AI Pro or Ultra for Gemini 4 Neon). The Google page opens in your browser; the Antigravity CLI keeps the sign-in in your system\'s keychain, iAgentHub never sees it.'}
              </div>
            </div>
            {!gemini.loggedIn && (
              <button className="btn small primary" disabled={!!busy} onClick={() => void act('gemini-login')}>
                {busy === 'gemini-login' ? 'Waiting for the browser…' : 'Sign in with Google'}
              </button>
            )}
          </div>
        </>
      )}
      <h4 className="set-sub">How Gemini works here</h4>
      <ul className="set-list">
        <li>
          iAgentHub adds its own entry to the Antigravity hooks (~/.gemini/config/hooks.json), next to yours. Through it come status, task, files that change, and
          the same safety rules as for Claude: Server access, iMonitoring and Cross-check can stop a call before it runs.
        </li>
        <li>Title, last answer and Past conversations come from Gemini's own conversation files. iAgentHub never reads or changes the sign-in.</li>
        <li>Shared chats, teams, chats that open chats, tasks at a set time and a separate working copy with Git work the same as for Claude and Codex.</li>
        <li>iAgentHub's instructions are in a small folder of each chat's own (an AGENTS.md), which Gemini reads at every start; your first message stays only yours.</li>
      </ul>
      <div className="set-row">
        <div className="set-text">
          <div className="set-title">Gemini approvals</div>
          <div className="set-desc">
            {(prefs.geminiApprovals ?? 'read') === 'ask'
              ? 'Gemini asks before every command, also one that only lists a folder or reads a file.'
              : (prefs.geminiApprovals ?? 'read') === 'read'
                ? 'Reading needs no click: its own file reading, and a command that only lists a folder or reads a file (Get-ChildItem, Get-Content, Select-String and the like) on its own. Anything that writes, deletes or runs something else, and any command line that does more than read, still asks.'
                : 'Gemini runs every tool and command without asking, also ones that change or delete files. iAgentHub\'s own rules (Server access, iMonitoring, email, Cross-check, its settings) still stop what they cover. Use it only in folders you can restore.'}
          </div>
        </div>
        <div className="set-ctl">
          <div className="segmented" role="radiogroup" aria-label="Gemini approvals">
            {(
              [
                ['ask', 'Ask for everything'],
                ['read', 'Auto-approve read-only'],
                ['all', 'Auto-approve all'],
              ] as const
            ).map(([v, l]) => (
              <button key={v} type="button" role="radio" aria-checked={(prefs.geminiApprovals ?? 'read') === v} className={(prefs.geminiApprovals ?? 'read') === v ? 'on' : ''} onClick={() => onPrefs({ geminiApprovals: v })}>
                {l}
              </button>
            ))}
          </div>
        </div>
      </div>
      <p className="set-desc">Applies to Gemini chats started from now on; one that runs now keeps what it started with.</p>

      <h3 className="setup-h">When a usage limit stops an agent</h3>
      <div className="set-row">
        <div className="set-text">
          <div className="set-title">Another agent goes on with the work</div>
          <div className="set-desc">
            {(prefs.limitHandover ?? 'off') === 'off'
              ? 'The chat waits until its limit is over (or continues by itself then, if you turned that on in its queue). You can still hand it over with the buttons next to Usage limit.'
              : `A new ${prefs.limitHandover === 'auto' ? 'chat with the agent that has the most of its limits left' : ownLlmOf(llms, prefs.limitHandover) ? `chat with your own LLM ${ownLlmOf(llms, prefs.limitHandover)!.name}` : `${prefs.limitHandover === 'codex' ? 'Codex' : prefs.limitHandover === 'gemini' ? 'Gemini' : 'Claude'} chat`} goes on right away. The stopped agent can not write a handover any more, so iAgentHub makes one from its conversation: what you asked, in order, its last answers and the files it changed. The new agent reads the project notes and the files and goes on with the next step. The stopped chat stays as it is and does not continue by itself, so two agents do not work on the same files. Not for teams and Cross-check.`}
          </div>
        </div>
        <div className="set-ctl">
          <div className="segmented" role="radiogroup" aria-label="When a usage limit stops an agent">
            {(
              [
                ['off', 'Wait'],
                ['auto', 'Auto'],
                ['claude', 'Claude'],
                ['codex', 'Codex'],
                ['gemini', 'Gemini'],
              ] as const
            ).map(([v, l]) => (
              <button key={v} type="button" role="radio" aria-checked={(prefs.limitHandover ?? 'off') === v} className={(prefs.limitHandover ?? 'off') === v ? 'on' : ''} onClick={() => onPrefs({ limitHandover: v })}>
                {l}
              </button>
            ))}
            {llms.map((x) => (
              <button key={x.id} type="button" role="radio" aria-checked={prefs.limitHandover === llmModel(x)} className={prefs.limitHandover === llmModel(x) ? 'on' : ''} title="Your own LLM (Settings → Own LLM)" onClick={() => onPrefs({ limitHandover: llmModel(x) as `llm:${string}` })}>
                {x.name}
              </button>
            ))}
          </div>
        </div>
      </div>

      <h3 className="setup-h">Cross-check</h3>
      <div className="set-row">
        <div className="set-text">
          <div className="set-title">Check each other before anything goes out</div>
          <div className="set-desc">
            Before an agent pushes to Git, makes a release or deploys, another agent checks its latest changes. The check opens as a chat named Cross-check under the one it checks, only reads, and what it finds
            goes back to the agent that wrote the code. The same chat is used for every check of that work, and after a fix it looks only at the fix. Only commands that really push, release or
            deploy are held. In a team the workers report to the manager, and only the manager sends the work out. You can let one go with Push anyway.
          </div>
        </div>
        <div className="set-ctl">
          <Toggle checked={!!prefs.crossCheck} onChange={(v) => onPrefs({ crossCheck: v })} label="Cross-check" />
        </div>
      </div>
      {prefs.crossCheck && (
        <>
          <div className="set-row">
            <div className="set-text">
              <div className="set-title">Who checks</div>
              <div className="set-desc">
                Auto: Codex checks Claude's work (Gemini when Codex is not installed, Claude when neither is), and Claude checks Codex's and Gemini's. Another agent mostly finds more than a second chat of the same one.
                With an own LLM the code goes to no other agent unless you say so. One chat can have a checker of its own: right-click it, then Cross-check by.
              </div>
            </div>
            <div className="set-ctl">
              <CheckerSelect value={prefs.crossCheckBy?.agent === 'auto' ? undefined : prefs.crossCheckBy} first={AUTO} label="Who checks" onChange={(by) => onPrefs({ crossCheckBy: by ?? { agent: 'auto' } })} />
            </div>
          </div>
          <div className="set-row">
            <div className="set-text">
              <div className="set-title">Ask me when the checker is near its limit</div>
              <div className="set-desc">
                Before a check starts, when the agent used this much of its 5-hour or weekly limit, you choose: go on, a smaller model, another agent or an own LLM. The question also comes to Telegram and Discord when approving is on there.
                Without an answer in 5 minutes the agent with the most of its limit left checks, and when one stops in the middle, another takes over.
              </div>
            </div>
            <div className="set-ctl">
              <select className="xc-select" aria-label="Ask when this much of the limit is used" value={prefs.crossCheckLimit ?? 80} onChange={(e) => onPrefs({ crossCheckLimit: Number(e.target.value) })}>
                {[50, 60, 70, 80, 90, 95].map((n) => (
                  <option key={n} value={n}>
                    At {n}%
                  </option>
                ))}
                <option value={100}>Only when it is used up</option>
              </select>
            </div>
          </div>
        </>
      )}
      <ul className="set-list">
        <li>Claude and Gemini are stopped by iAgentHub until the check passes. Codex has no such hook: it is told to ask iAgentHub first, and if it pushes without asking, the check runs right after and you get a notice.</li>
        <li>Chats that are already open learn about it the next time they start; until then Claude and Gemini are still stopped, and Codex is checked after it pushes.</li>
        <li>A check looks at what is new since the last check that passed (or since what is already pushed). After three checks in a row that do not pass, the agent stops and tells you what is open.</li>
      </ul>
      {error && <div className="git-error">{error}</div>}
      {log.length > 0 && (
        <pre className="setup-log" ref={logRef}>
          {log.join('\n')}
        </pre>
      )}
    </div>
  );
}
