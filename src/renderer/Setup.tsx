import { useCallback, useEffect, useRef, useState } from "react";
import type { GithubState, ToolState } from "../shared/types";
import { errorText, hub } from "./api";
import { Modal } from "./Modals";

/**
 * Tools the app needs, GitHub sign-in and the commit name. On first start all of it; in Settings the programs
 * (iAgentHub → Programs) and the GitHub account (Connections → GitHub) are separate pages.
 */
export function SetupPanel({
  onOpenSection,
  part,
}: {
  onOpenSection?: (section: "access" | "google" | "agents") => void;
  part?: "programs" | "github";
}) {
  const [tools, setTools] = useState<ToolState[] | null>(null);
  const [gh, setGh] = useState<GithubState | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [log, setLog] = useState<string[]>([]);
  const [code, setCode] = useState("");
  const [error, setError] = useState("");
  const logRef = useRef<HTMLPreElement>(null);

  const load = useCallback(async () => {
    try {
      const [t, g] = await Promise.all([hub.tools(), hub.github()]);
      setTools(t);
      setGh(g);
    } catch (e) {
      setError(errorText(e));
    }
  }, []);

  useEffect(() => {
    void load();
    return hub.onSetupLog((l) => {
      if (l.startsWith("CODE:")) setCode(l.slice(5));
      else setLog((x) => [...x.slice(-300), l]);
    });
  }, [load]);

  useEffect(() => {
    logRef.current?.scrollTo({ top: logRef.current.scrollHeight });
  }, [log]);

  const act = async (label: string, fn: () => Promise<unknown>) => {
    setBusy(label);
    setError("");
    try {
      await fn();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(null);
      setCode("");
      await load();
    }
  };

  const ghTool = tools?.find((t) => t.key === "gh");
  const identityDiffers =
    gh?.loggedIn && (gh.gitName !== gh.name || gh.gitEmail !== gh.email);

  const programs = part !== "github";
  const github = part !== "programs";

  return (
    <div className="setup">
      {programs && (
        <>
          {part ? (
            <p className="set-intro">
              The programs iAgentHub runs. Missing ones install with one click;
              updates for Codex are under Updates.
            </p>
          ) : (
            <h3 className="setup-h">Programs iAgentHub uses</h3>
          )}
          {!tools && <p className="set-desc">Checking…</p>}
          {tools?.map((t) => (
            <div
              key={t.key}
              className={`tool-row ${t.installed ? "ok" : "missing"}`}
            >
              <span className="tool-dot" />
              <div className="tool-text">
                <div className="set-title">
                  {t.label}{" "}
                  {t.installed ? (
                    <span className="badge ok">Installed</span>
                  ) : t.optional ? (
                    <span className="badge">Optional</span>
                  ) : (
                    <span className="badge warn">Missing</span>
                  )}
                </div>
                <div className="set-desc">
                  {t.installed ? t.version : t.why}
                  {!t.installed && t.hint ? ` ${t.hint}` : ""}
                </div>
              </div>
              {!t.installed && (
                <button
                  className="btn small primary"
                  disabled={!!busy || !t.canInstall}
                  onClick={() => void act(t.key, () => hub.installTool(t.key))}
                  title={
                    t.canInstall
                      ? ""
                      : (t.hint ??
                        "winget (Windows) or Homebrew (Mac) is needed to install this")
                  }
                >
                  {busy === t.key ? "Installing…" : "Install"}
                </button>
              )}
            </div>
          ))}
          {tools && tools.some((t) => !t.installed && !t.optional) && (
            <p className="set-desc">
              Install uses the official installer (winget on Windows, Homebrew
              on Mac; Claude Code from claude.ai). Windows may ask for
              permission.
            </p>
          )}
        </>
      )}

      {github && (
        <>
          {!part && <h3 className="setup-h">GitHub account</h3>}
          <p className="set-desc">
            Your GitHub account is separate from your Claude account. Connecting
            it lets you publish a project to GitHub (private or public) and push
            commits. The sign-in stays in this computer's credential store,
            never in the data folder.
          </p>
          {gh && !gh.ghInstalled && (
            <p className="set-desc">
              {part
                ? "Install GitHub CLI first, in iAgentHub → Programs."
                : "Install GitHub CLI above first."}
            </p>
          )}
          {gh?.ghInstalled && !gh.loggedIn && (
            <div className="tool-row missing">
              <span className="tool-dot" />
              <div className="tool-text">
                <div className="set-title">Not connected</div>
                <div className="set-desc">
                  GitHub opens in your browser. Paste the code shown here and
                  approve.
                </div>
              </div>
              <button
                className="btn small primary"
                disabled={!!busy}
                onClick={() => void act("login", () => hub.githubLogin())}
              >
                {busy === "login" ? "Waiting for GitHub…" : "Connect GitHub"}
              </button>
            </div>
          )}
          {code && (
            <div className="gh-code">
              <span>Code for GitHub:</span>
              <code>{code}</code>
              <button
                className="btn small"
                onClick={() => void hub.clipboardWrite(code)}
              >
                Copy
              </button>
              <button
                className="btn small ghost"
                onClick={() =>
                  void hub.openExternal("https://github.com/login/device")
                }
              >
                Open GitHub again
              </button>
            </div>
          )}
          {gh?.loggedIn && (
            <>
              <div className="tool-row ok">
                <span className="tool-dot" />
                <div className="tool-text">
                  <div className="set-title">
                    Connected as {gh.login}{" "}
                    <span className="badge ok">Connected</span>
                  </div>
                  <div className="set-desc">
                    Commits are signed as {gh.gitName || "nobody yet"}
                    {gh.gitEmail ? ` <${gh.gitEmail}>` : ""}.
                  </div>
                </div>
                <button
                  className="btn small ghost"
                  disabled={!!busy}
                  onClick={() => void act("logout", () => hub.githubLogout())}
                >
                  Disconnect
                </button>
              </div>
              {identityDiffers && (
                <div className="tool-row">
                  <span className="tool-dot" />
                  <div className="tool-text">
                    <div className="set-title">
                      Use the GitHub account for commits
                    </div>
                    <div className="set-desc">
                      Sets the commit name to {gh.name} and the email to{" "}
                      {gh.email}
                      {gh.email?.includes("noreply")
                        ? " (GitHub's private address, so your real email stays hidden)"
                        : ""}
                      .
                    </div>
                  </div>
                  <button
                    className="btn small"
                    disabled={!!busy}
                    onClick={() =>
                      void act("identity", () => hub.githubUseIdentity())
                    }
                  >
                    Use it
                  </button>
                </div>
              )}
            </>
          )}
        </>
      )}
      {onOpenSection && (
        <>
          <h3 className="setup-h">Optional</h3>
          <div className="tool-row">
            <span className="tool-dot" />
            <div className="tool-text">
              <div className="set-title">OpenAI Codex and Google Gemini</div>
              <div className="set-desc">
                Run Codex (with your ChatGPT account) or Gemini (with your Google
                account) in an instance instead of Claude. Install and sign in
                from the app.
              </div>
            </div>
            <button
              className="btn small"
              onClick={() => onOpenSection("agents")}
            >
              Set up
            </button>
          </div>
          <div className="tool-row">
            <span className="tool-dot" />
            <div className="tool-text">
              <div className="set-title">Server access</div>
              <div className="set-desc">
                Let Claude run commands on servers saved in Remote Desktop
                Manager, after you approve each one. Windows only.
              </div>
            </div>
            <button
              className="btn small"
              onClick={() => onOpenSection("access")}
            >
              Set up
            </button>
          </div>
          <div className="tool-row">
            <span className="tool-dot" />
            <div className="tool-text">
              <div className="set-title">Google</div>
              <div className="set-desc">
                Gmail, Calendar and Drive in every instance, with your email
                signature.
              </div>
            </div>
            <button
              className="btn small"
              onClick={() => onOpenSection("google")}
            >
              Set up
            </button>
          </div>
        </>
      )}
      {error && <div className="git-error">{error}</div>}
      {log.length > 0 && (
        <pre className="setup-log" ref={logRef}>
          {log.join("\n")}
        </pre>
      )}
    </div>
  );
}

/** Shown on first start when something is missing. */
export function SetupModal({
  onClose,
  onOpenSection,
}: {
  onClose: () => void;
  onOpenSection?: (section: "access" | "google" | "agents") => void;
}) {
  return (
    <Modal title="Set up iAgentHub" onClose={onClose} className="setup-modal">
      <p className="set-desc">
        iAgentHub checked what it needs. Install what is missing with one click.
        You can do this later in Settings → Setup.
      </p>
      <SetupPanel onOpenSection={onOpenSection} />
      <div className="modal-actions">
        <button className="btn primary" onClick={onClose}>
          Done
        </button>
      </div>
    </Modal>
  );
}
