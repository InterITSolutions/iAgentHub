import { useCallback, useEffect, useRef, useState } from 'react';
import type { AgentKind, CodexState, Prefs, ToolState } from '../shared/types';
import { errorText, hub } from './api';
import { CodexUpdateButton, useCodexUpdates } from './Extras';
import { Toggle } from './ui';

export const AGENT_LABEL: Record<AgentKind, string> = { claude: 'Claude', codex: 'Codex' };

/** Small tag that tells which agent runs in an instance or wrote a conversation. */
export function AgentBadge({ agent, compact }: { agent?: AgentKind; compact?: boolean }) {
  const a = agent ?? 'claude';
  return (
    <span className={`agent-badge ag-${a} ${compact ? 'compact' : ''}`} title={a === 'codex' ? 'OpenAI Codex' : 'Claude Code'}>
      {compact ? (a === 'codex' ? 'Cx' : 'Cl') : AGENT_LABEL[a]}
    </span>
  );
}

/**
 * Which agents a feature is for: Claude, Codex or both, as two check boxes, with a note on what
 * turning Codex on means.
 */
export function AgentScope({ value, onChange, codexNote }: { value: AgentKind[]; onChange: (v: AgentKind[]) => void; codexNote?: string }) {
  const has = (a: AgentKind) => value.includes(a);
  const set = (a: AgentKind, on: boolean) => onChange((['claude', 'codex'] as const).filter((x) => (x === a ? on : has(x))));
  return (
    <div className="agent-scope">
      {(['claude', 'codex'] as const).map((a) => (
        <label key={a} className={`agent-scope-row ${has(a) ? 'on' : ''}`}>
          <input type="checkbox" checked={has(a)} onChange={(e) => set(a, e.target.checked)} />
          <AgentBadge agent={a} />
          <span>{a === 'claude' ? 'Claude Code' : 'Codex'}</span>
        </label>
      ))}
      {has('codex') && codexNote && <p className="agent-scope-note">{codexNote}</p>}
      {!value.length && <p className="agent-scope-note">Turned off for both.</p>}
    </div>
  );
}

/** Claude or Codex, as two buttons. */
export function AgentPicker({ value, onChange, codex }: { value: AgentKind; onChange: (a: AgentKind) => void; codex?: CodexState | null }) {
  return (
    <div className="segmented agent-picker" role="radiogroup" aria-label="Agent">
      {(['claude', 'codex'] as const).map((a) => (
        <button
          key={a}
          type="button"
          role="radio"
          aria-checked={value === a}
          className={value === a ? 'on' : ''}
          onClick={() => onChange(a)}
          title={a === 'codex' && codex && !codex.installed ? 'Codex is not installed yet: Settings → Claude and Codex' : undefined}
        >
          <i className={`ag-dot ag-${a}`} />
          {AGENT_LABEL[a]}
          {a === 'codex' && codex && !codex.installed && <small> not installed</small>}
        </button>
      ))}
    </div>
  );
}

export function useCodexState(): [CodexState | null, () => Promise<void>] {
  const [st, setSt] = useState<CodexState | null>(null);
  const load = useCallback(async () => {
    try {
      setSt(await hub.codex());
    } catch {
      setSt({ installed: false, canInstall: true, loggedIn: null });
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);
  return [st, load];
}

/** Settings → Claude and Codex: which agent new instances use, and Codex install and sign-in. */
export function AgentsPanel({ prefs, onPrefs }: { prefs: Prefs; onPrefs: (p: Partial<Prefs>) => void }) {
  const [codex, reload] = useCodexState();
  const cu = useCodexUpdates();
  const [claude, setClaude] = useState<ToolState | null>(null);
  const [busy, setBusy] = useState<'install' | 'login' | null>(null);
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

  const act = async (what: 'install' | 'login') => {
    setBusy(what);
    setError('');
    setLog([]);
    try {
      if (what === 'install') await hub.installTool('codex');
      else await hub.codexLogin();
    } catch (e) {
      setError(errorText(e));
    }
    setBusy(null);
    await reload();
  };

  const agent = prefs.defaultAgent ?? 'claude';

  return (
    <div className="setup">
      <p className="set-intro">
        Every instance runs one agent: Claude Code or OpenAI Codex. Both show up in the same list, side by side, in Past conversations and in the plan usage at the top.
      </p>
      <div className="set-row">
        <div className="set-text">
          <div className="set-title">New instances start with</div>
          <div className="set-desc">You can still pick the other one each time you start an instance.</div>
        </div>
        <div className="set-ctl">
          <AgentPicker value={agent} onChange={(a) => onPrefs({ defaultAgent: a })} codex={codex} />
        </div>
      </div>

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
            When Claude asks whether you trust a folder, iAgentHub answers Yes for you, and Codex starts with the folder trusted instead of asking. A trusted
            folder's own Claude and Codex settings and hooks run, so turn this on only if you open folders you know.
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

      <h3 className="setup-h">Cross-check</h3>
      <div className="set-row">
        <div className="set-text">
          <div className="set-title">Check each other before anything goes out</div>
          <div className="set-desc">
            Before an agent pushes to Git, makes a release or deploys, the other agent checks its latest changes: Codex checks Claude's and Claude checks Codex's
            (Claude checks Claude when Codex is not installed). The check opens as a chat named Cross-check under the one it checks, only reads, and what it finds
            goes back to the agent that wrote the code, which fixes it and tries again. You can let one go with Push anyway.
          </div>
        </div>
        <div className="set-ctl">
          <Toggle checked={!!prefs.crossCheck} onChange={(v) => onPrefs({ crossCheck: v })} label="Cross-check" />
        </div>
      </div>
      <ul className="set-list">
        <li>Claude is stopped by iAgentHub until the check passes. Codex has no such hook: it is told to ask iAgentHub first, and if it pushes without asking, the check runs right after and you get a notice.</li>
        <li>Chats that are already open learn about it the next time they start; until then Claude is still stopped, and Codex is checked after it pushes.</li>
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
