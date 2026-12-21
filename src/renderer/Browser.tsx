import { useEffect, useRef, useState } from 'react';
import type { BrowserState, Prefs } from '../shared/types';
import { errorText, hub } from './api';
import { ConfirmButton, Toggle } from './ui';

type Part = 'chrome' | 'node' | 'extension' | 'playwright';

function Item({ ok, label, info, why, action }: { ok: boolean; label: string; info: string; why: string; action?: React.ReactNode }) {
  return (
    <div className={`tool-row ${ok ? 'ok' : 'missing'}`}>
      <span className="tool-dot" />
      <div className="tool-text">
        <div className="set-title">
          {label} {ok ? <span className="badge ok">Ready</span> : <span className="badge warn">Missing</span>}
        </div>
        <div className="set-desc">{ok ? info : why}</div>
      </div>
      {action}
    </div>
  );
}

/** Settings → Browser: Claude in Chrome for Claude, Playwright for Codex. */
export function BrowserPanel({ prefs, onPrefs }: { prefs: Prefs; onPrefs: (p: Partial<Prefs>) => void }) {
  const [st, setSt] = useState<BrowserState | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [log, setLog] = useState<string[]>([]);
  const logRef = useRef<HTMLPreElement>(null);

  useEffect(() => {
    void hub.browser().then(setSt).catch((e) => setError(errorText(e)));
    return hub.onSetupLog((l) => {
      if (!l.startsWith('CODE:')) setLog((x) => [...x.slice(-300), l]);
    });
  }, []);
  useEffect(() => {
    logRef.current?.scrollTo({ top: logRef.current.scrollHeight });
  }, [log]);

  const act = async (label: string, fn: () => Promise<BrowserState>) => {
    setBusy(label);
    setError('');
    try {
      setSt(await fn());
    } catch (e) {
      setError(errorText(e));
      void hub.browser().then(setSt).catch(() => {});
    } finally {
      setBusy(null);
    }
  };
  const setup = (part: Part) => void act(part, () => hub.browserSetup(part));
  const btn = (part: Part, label: string, disabled = false) => (
    <button className="btn small primary" disabled={!!busy || disabled} onClick={() => setup(part)}>
      {busy === part ? 'Working…' : label}
    </button>
  );
  const on = !!prefs.claudeChrome;
  const browserName = st?.playwrightBrowser === 'msedge' ? 'Microsoft Edge' : 'Google Chrome';

  return (
    <div className="setup browser-set">
      <p className="set-desc">
        Claude and Codex can open web pages, click, type and read them in a browser window you can watch while they work. Ask them in the terminal, for example "open example.com and check the contact form".
      </p>
      {!st && !error && <p className="set-desc">Looking at what is installed…</p>}

      {st && (
        <>
          <h3 className="setup-h">Claude: Claude in Chrome</h3>
          <p className="set-desc">Claude works in your own Chrome, with your sign-ins. Which sites it may use is set in the extension.</p>
          <Item
            ok={st.chrome}
            label="Google Chrome"
            info="Installed"
            why="Claude in Chrome runs in Google Chrome."
            action={!st.chrome && btn('chrome', 'Install', !st.canInstall)}
          />
          <Item
            ok={st.claudeExtension}
            label="Claude in Chrome extension"
            info="Added to Chrome"
            why="Opens its page in the Chrome Web Store: click Add to Chrome, then sign in with the same Claude account as Claude Code."
            action={
              <button className={`btn small ${st.claudeExtension ? 'ghost' : 'primary'}`} disabled={!!busy || !st.chrome} onClick={() => setup('extension')}>
                {st.claudeExtension ? 'Open its page' : 'Get it'}
              </button>
            }
          />
          <div className="set-row">
            <div className="set-text">
              <div className="set-title">Claude may use Chrome</div>
              <div className="set-desc">
                Claude instances start with Claude in Chrome turned on. Applies to instances started or continued after the change. Turn it on only if you are fine with Claude acting on sites where you are signed in.
                {on && !st.claudeExtension && <span className="warn-text"> The extension is not added yet, so Claude can not use Chrome.</span>}
              </div>
            </div>
            <div className="set-ctl">
              <Toggle checked={on} onChange={(v) => onPrefs({ claudeChrome: v })} label="Claude may use Chrome" />
            </div>
          </div>

          <h3 className="setup-h">Codex: Playwright</h3>
          <p className="set-desc">
            Codex gets browser tools from Playwright. It opens its own {browserName} window, which you can watch, without your sign-ins. This is set up in Codex itself, so every Codex instance started afterwards has it, also outside iAgentHub. In iAgentHub, Codex asks you before every step in the browser (open a page, click, type).
          </p>
          {!st.codex && <p className="set-desc">Install Codex first, in Settings → Programs.</p>}
          <Item
            ok={!!st.node}
            label="Node.js"
            info={st.node ?? ''}
            why="Playwright runs on Node.js."
            action={!st.node && btn('node', 'Install', !st.canInstall)}
          />
          <Item
            ok={!!st.playwrightBrowser}
            label="Browser for Playwright"
            info={browserName}
            why="Playwright uses Google Chrome, or Microsoft Edge on Windows."
            action={!st.playwrightBrowser && btn('chrome', 'Install Chrome', !st.canInstall)}
          />
          <Item
            ok={st.playwright}
            label="Playwright for Codex"
            info="Set up in Codex. Codex instances started from now on can use a browser."
            why="Adds Playwright to Codex's settings."
            action={
              st.playwright ? (
                <ConfirmButton
                  label="Remove"
                  confirmLabel="Remove from Codex?"
                  className="small"
                  onConfirm={() => void act('remove', () => hub.browserRemovePlaywright())}
                />
              ) : (
                btn('playwright', 'Set up', !st.codex || !st.node || !st.playwrightBrowser)
              )
            }
          />
        </>
      )}
      {error && <div className="git-error">{error}</div>}
      {log.length > 0 && (
        <pre className="setup-log" ref={logRef}>
          {log.join('\n')}
        </pre>
      )}
    </div>
  );
}
