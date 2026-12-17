import { useEffect, useRef, useState } from 'react';
import type { AgentKind, GoogleKey, GoogleState } from '../shared/types';
import { AgentScope } from './Agents';
import { errorText, hub } from './api';
import { SignatureEditor } from './Signature';

const CONNECTORS_URL = 'https://claude.ai/settings/connectors';

function StatusBadge({ s }: { s: GoogleState['services'][number]['status'] }) {
  if (s === 'connected') return <span className="badge ok">Connected</span>;
  if (s === 'needs-login') return <span className="badge warn">Sign-in needed</span>;
  if (s === 'failed') return <span className="badge warn">Not working</span>;
  if (s === 'missing') return <span className="badge">Not added</span>;
  return <span className="badge">Not checked</span>;
}

const CODEX_NOTE =
  'Codex has no hooks in iAgentHub, so iAgentHub can not add your signature to the emails Codex writes, and can not make it ask you before an email goes out; that depends on Codex\'s own approval setting. Codex keeps the Client secret in its settings file (config.toml in its folder).';

/** One row per Google service, with sign-in and removal for one agent. */
function ServiceRows({ services, agent, busy, act }: { services: GoogleState['services']; agent: AgentKind; busy: string | null; act: (label: string, fn: () => Promise<GoogleState>) => Promise<void> }) {
  const who = agent === 'codex' ? 'Codex' : 'Claude Code';
  return (
    <>
      {services.map((s) => (
        <div key={s.key} className={`tool-row ${s.status === 'connected' ? 'ok' : s.status === 'missing' ? '' : 'missing'}`}>
          <span className="tool-dot" />
          <div className="tool-text">
            <div className="set-title">
              {s.label} <StatusBadge s={s.status} />
            </div>
            <div className="set-desc">{s.what}</div>
          </div>
          {(s.status === 'needs-login' || s.status === 'failed') && (
            <button className="btn small primary" disabled={!!busy} onClick={() => void act(`login:${agent}:${s.name}`, () => hub.googleLogin(s.name, agent))}>
              {busy === `login:${agent}:${s.name}` ? 'Waiting for Google…' : 'Sign in'}
            </button>
          )}
          {s.status === 'connected' && (
            <button className="btn small ghost" disabled={!!busy} onClick={() => void act('logout', () => hub.googleLogout(s.name, agent))}>
              Sign out
            </button>
          )}
          {s.status !== 'missing' && s.status !== 'unknown' && (
            <button className="btn small ghost" disabled={!!busy} onClick={() => void act('remove', () => hub.googleRemove(s.key, agent))} title={`Removes it from ${who}`}>
              Remove
            </button>
          )}
        </div>
      ))}
    </>
  );
}

/** Settings → Google: Gmail, Calendar and Drive for Claude Code and Codex, and the mail signature. */
export function GooglePanel() {
  const [st, setSt] = useState<GoogleState | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [log, setLog] = useState<string[]>([]);
  const [clientId, setClientId] = useState('');
  const [secret, setSecret] = useState('');
  const [keys, setKeys] = useState<GoogleKey[]>(['gmail', 'calendar', 'drive']);
  const [agents, setAgents] = useState<AgentKind[]>(['claude']);
  const [copied, setCopied] = useState('');
  const logRef = useRef<HTMLPreElement>(null);

  const act = async (label: string, fn: () => Promise<GoogleState>) => {
    setBusy(label);
    setError('');
    try {
      setSt(await fn());
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(null);
    }
  };

  useEffect(() => {
    void hub.google().then(setSt);
    void act('check', () => hub.google(true));
    return hub.onSetupLog((l) => !l.startsWith('CODE:') && setLog((x) => [...x.slice(-300), l]));
  }, []);

  useEffect(() => {
    logRef.current?.scrollTo({ top: logRef.current.scrollHeight });
  }, [log]);

  const copy = (t: string) => {
    void hub.clipboardWrite(t);
    setCopied(t);
    setTimeout(() => setCopied(''), 1500);
  };


  return (
    <div className="setup google">
      <p className="set-desc">
        Connect Gmail, Calendar and Drive to Claude Code, Codex or both, so every instance can read and write your mail and events when you ask. You sign in at Google; the agent keeps
        only Google's sign-in token, never your password. With Claude Code, sending an email always asks you first.
      </p>

      <div className="access-head">
        <h3 className="setup-h">Connected in Claude Code</h3>
        <button className="btn small ghost" disabled={!!busy} onClick={() => void act('check', () => hub.google(true))}>
          {busy === 'check' ? 'Checking…' : 'Check again'}
        </button>
      </div>
      {st?.error && <div className="git-error">{st.error}</div>}
      {!st?.checked && <p className="set-desc">Asking Claude Code…</p>}
      {st?.checked && <ServiceRows services={st.services} agent="claude" busy={busy} act={act} />}
      {st?.checked && st.connectors.length > 0 && (
        <>
          <p className="set-desc">From your Claude account:</p>
          {st.connectors.map((c) => (
            <div key={c.name} className={`tool-row ${c.status === 'connected' ? 'ok' : 'missing'}`}>
              <span className="tool-dot" />
              <div className="tool-text">
                <div className="set-title">
                  {c.name.replace(/^claude\.ai /i, '')} <StatusBadge s={c.status} />
                </div>
                <div className="set-desc">Turned on at claude.ai, so it is in every instance already.</div>
              </div>
              {c.status !== 'connected' && (
                <button className="btn small primary" disabled={!!busy} onClick={() => void act('login:' + c.name, () => hub.googleLogin(c.name))}>
                  {busy === 'login:' + c.name ? 'Waiting…' : 'Sign in'}
                </button>
              )}
            </div>
          ))}
        </>
      )}

      <h3 className="setup-h">Connected in Codex</h3>
      {st && !st.codex.available && <p className="set-desc">Codex is not installed. Settings → Claude, Codex and Gemini installs it.</p>}
      {st?.codex.error && <div className="git-error">{st.codex.error}</div>}
      {st && st.codex.available && !st.codex.checked && <p className="set-desc">Asking Codex…</p>}
      {st?.codex.checked && st.codex.available && <ServiceRows services={st.codex.services} agent="codex" busy={busy} act={act} />}

      <h3 className="setup-h">Connect from here</h3>
      <p className="set-desc">Google asks for your own sign-in client the first time. It is free and takes about three minutes.</p>
      <ol className="g-steps">
        <li>
          <div className="set-title">Create the client at Google</div>
          <div className="set-desc">
            Choose or create a project, name the client "iAgentHub", and tick <b>Use this client for an AI-powered agent</b>.
          </div>
          <button className="btn small" onClick={() => void hub.openExternal(st?.setupUrl ?? '')}>
            Open Google setup
          </button>
        </li>
        <li>
          <div className="set-title">Add both of these as authorized redirect URIs</div>
          {st?.redirectUris.map((u) => (
            <div key={u} className="g-copy">
              <code>{u}</code>
              <button className="btn small ghost" onClick={() => copy(u)}>
                {copied === u ? 'Copied' : 'Copy'}
              </button>
            </div>
          ))}
        </li>
        <li>
          <div className="set-title">Paste the Client ID and Client secret, and choose what to connect</div>
          <div className="field">
            <input placeholder="Client ID (….apps.googleusercontent.com)" value={clientId} onChange={(e) => setClientId(e.target.value)} spellCheck={false} />
          </div>
          <div className="field">
            <input type="password" placeholder="Client secret" value={secret} onChange={(e) => setSecret(e.target.value)} spellCheck={false} autoComplete="off" />
          </div>
          <div className="g-keys">
            {st?.services.map((s) => (
              <label key={s.key}>
                <input type="checkbox" checked={keys.includes(s.key)} onChange={(e) => setKeys((k) => (e.target.checked ? [...k, s.key] : k.filter((x) => x !== s.key)))} />
                {s.label}
              </label>
            ))}
          </div>
          <div className="set-title">For</div>
          <AgentScope value={agents} onChange={setAgents} codexNote={CODEX_NOTE} />
          <button
            className="btn small primary"
            disabled={!!busy || !clientId.trim() || !secret.trim() || !keys.length || !agents.length}
            onClick={() =>
              void act('connect', async () => {
                const r = await hub.googleConnect(clientId, secret, keys, agents);
                setSecret('');
                return r;
              })
            }
          >
            {busy === 'connect' ? 'Adding…' : agents.length === 2 ? 'Add to Claude Code and Codex' : agents[0] === 'codex' ? 'Add to Codex' : 'Add to Claude Code'}
          </button>
          <div className="set-desc">The secret goes straight to the agent; iAgentHub does not keep it.</div>
        </li>
        <li>
          <div className="set-title">Press Sign in next to each service above</div>
          <div className="set-desc">Instances that are already open see the new connection after you restart them.</div>
        </li>
      </ol>

      <h3 className="setup-h">Or through your Claude account</h3>
      <p className="set-desc">
        No Google client needed: on claude.ai, open Settings → Connectors and turn on Gmail, Google Calendar and Google Drive. They then appear in every Claude Code instance on their own, and
        show up in the list above, where you can sign in. This needs a paid Claude plan.
      </p>
      <div>
        <button className="btn small" onClick={() => void hub.openExternal(CONNECTORS_URL)}>
          Open Claude connectors
        </button>
      </div>

      <h3 className="setup-h">Your email signature</h3>
      <p className="set-desc">
        iAgentHub puts it on every email and draft Claude writes in Gmail, so it does not depend on Claude remembering. Sending always asks you first.
      </p>
      {st && <SignatureEditor value={st.signature} busy={!!busy} onSave={(s) => void act('sig', () => hub.googleSetSignature(s))} />}

      {error && <div className="git-error">{error}</div>}
      {log.length > 0 && (
        <pre className="setup-log" ref={logRef}>
          {log.join('\n')}
        </pre>
      )}
    </div>
  );
}
