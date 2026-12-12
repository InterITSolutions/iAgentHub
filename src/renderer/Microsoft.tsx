import { useEffect, useRef, useState } from 'react';
import type { GoogleState, MicrosoftState } from '../shared/types';
import { SignatureEditor } from './Signature';
import { errorText, hub } from './api';

const STATUS: Record<MicrosoftState['connectors'][number]['status'], string> = {
  connected: 'Connected',
  'needs-login': 'Sign-in needed',
  failed: 'Not working',
  missing: 'Not added',
  unknown: 'Unknown',
};

/** Settings → Microsoft: Outlook, Teams, OneDrive and SharePoint through the agents' own accounts. */
export function MicrosoftPanel() {
  const [st, setSt] = useState<MicrosoftState | null>(null);
  const [google, setGoogle] = useState<GoogleState | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [log, setLog] = useState<string[]>([]);
  const logRef = useRef<HTMLPreElement>(null);

  const act = async <T,>(label: string, fn: () => Promise<T>, then: (v: T) => void) => {
    setBusy(label);
    setError('');
    try {
      then(await fn());
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(null);
    }
  };

  useEffect(() => {
    void hub.microsoft().then(setSt);
    void hub.google().then(setGoogle);
    void act('check', () => hub.microsoft(true), setSt);
    return hub.onSetupLog((l) => !l.startsWith('CODE:') && setLog((x) => [...x.slice(-200), l]));
  }, []);

  useEffect(() => {
    logRef.current?.scrollTo({ top: logRef.current.scrollHeight });
  }, [log]);

  const sigMode = google?.signature.mode;

  return (
    <div className="setup microsoft">
      <p className="set-desc">
        Outlook mail and calendar, OneDrive, SharePoint and Teams come to Claude Code and Codex through their own accounts: the Microsoft 365 connector of your Claude account, and the
        Microsoft apps of your ChatGPT account in Codex. You sign in at Microsoft; iAgentHub never sees your Microsoft password or token. It adds your signature to the mail Claude writes
        and asks you before anything goes out to other people.
      </p>

      <div className="access-head">
        <h3 className="setup-h">Claude Code</h3>
        <button className="btn small ghost" disabled={!!busy} onClick={() => void act('check', () => hub.microsoft(true), setSt)}>
          {busy === 'check' ? 'Checking…' : 'Check again'}
        </button>
      </div>
      {st?.error && <div className="git-error">{st.error}</div>}
      {!st?.checked && <p className="set-desc">Asking Claude Code…</p>}
      {st?.checked &&
        st.connectors.map((c) => (
          <div key={c.name} className={`tool-row ${c.status === 'connected' ? 'ok' : 'missing'}`}>
            <span className="tool-dot" />
            <div className="tool-text">
              <div className="set-title">
                {c.name.replace(/^claude\.ai /i, '')} <span className={`badge ${c.status === 'connected' ? 'ok' : 'warn'}`}>{STATUS[c.status]}</span>
              </div>
              <div className="set-desc">From your Claude account, so every Claude Code instance has it.</div>
            </div>
            {c.status !== 'connected' && (
              <button className="btn small primary" disabled={!!busy} onClick={() => void act('login:' + c.name, () => hub.microsoftLogin(c.name), setSt)}>
                {busy === 'login:' + c.name ? 'Waiting…' : 'Sign in'}
              </button>
            )}
          </div>
        ))}
      {st?.checked && !st.error && st.connectors.length === 0 && (
        <div className="tool-row missing">
          <span className="tool-dot" />
          <div className="tool-text">
            <div className="set-title">Microsoft 365 is not connected yet</div>
            <div className="set-desc">Connect it once at claude.ai, as below. Claude Code has to be signed in with the same Claude account.</div>
          </div>
        </div>
      )}
      <ol className="g-steps">
        <li>
          <div className="set-title">Open the connectors of your Claude account</div>
          <button className="btn small" onClick={() => void hub.openExternal(st?.connectorsUrl ?? 'https://claude.ai/customize/connectors')}>
            Open Claude connectors
          </button>
        </li>
        <li>
          <div className="set-title">Choose Microsoft 365, then Connect</div>
          <div className="set-desc">
            Pick a personal account (Outlook.com: mail, calendar and OneDrive) or a work or school account (also SharePoint and Teams). For a work or school account, a Microsoft 365
            administrator of your organisation allows it once; on a Claude Team or Enterprise plan, an owner adds the connector first.
          </div>
        </li>
        <li>
          <div className="set-title">Press Check again</div>
          <div className="set-desc">New instances have it right away; restart the ones that are already open.</div>
        </li>
      </ol>

      <h3 className="setup-h">Codex</h3>
      <p className="set-desc">
        In a Codex instance, type <code>/apps</code> and connect the Microsoft apps you want (Outlook, Teams, SharePoint). They belong to your ChatGPT account, so they are then in every Codex
        instance. iAgentHub can not see which apps Codex has, and can not stop a message Codex sends: it tells Codex to add your signature, to show you every email, message or calendar change
        first and to wait for your OK. Codex also asks you before it uses an app that changes something.
      </p>

      <h3 className="setup-h">What iAgentHub asks you about</h3>
      <p className="set-desc">With Claude Code, these always ask you first, whatever else you allowed:</p>
      <ul className="ms-asks">
        <li>sending, forwarding or replying to an email, and saving a draft (with your signature added)</li>
        <li>sending a Teams message or starting a chat</li>
        <li>creating, changing, deleting or answering a calendar event, which can notify the people invited</li>
        <li>changing your automatic replies</li>
      </ul>
      <p className="set-desc">Reading and searching mail, calendar, files and chats does not ask; Claude Code's own permission settings still apply.</p>

      <h3 className="setup-h">Your email signature</h3>
      <p className="set-desc">
        The same signature as for Gmail. Outlook does not add its own signature to mail sent this way, so choose <b>Use a signature saved here</b> to have one on Outlook mail
        {sigMode === 'gmail' ? '. Right now Outlook mail goes without a signature.' : '.'}
      </p>
      {google && <SignatureEditor value={google.signature} busy={!!busy} onSave={(s) => void act('sig', () => hub.googleSetSignature(s), setGoogle)} />}

      {error && <div className="git-error">{error}</div>}
      {log.length > 0 && (
        <pre className="setup-log" ref={logRef}>
          {log.join('\n')}
        </pre>
      )}
    </div>
  );
}
