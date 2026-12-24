import { useCallback, useEffect, useMemo, useState } from 'react';
import type { GitFile, GitState } from '../shared/types';
import { errorText, hub, isMac } from './api';
import { DiffView } from './DiffView';
import { GitHistoryView, MergeIcon } from './GitHistory';
import { GithubSection } from './GithubPublish';
import { Modal } from './Modals';
import { folderName } from './util';

const OPERATION = { merge: 'Merge', rebase: 'Rebase', 'cherry-pick': 'Cherry-pick', revert: 'Revert' } as const;

export function GitModal({ cwd, onClose, onAskClaude, onAsk, onSetup }: { cwd: string; onClose: () => void; onAskClaude?: () => void; onAsk?: (text: string) => void; onSetup: () => void }) {
  const [st, setSt] = useState<GitState | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState('');
  const [unchecked, setUnchecked] = useState<Set<string>>(new Set());
  const [view, setView] = useState<{ file: GitFile; text: string } | null>(null);
  /** Until one is clicked: Changes when there are any, otherwise History. */
  const [picked, setTab] = useState<'changes' | 'history' | null>(null);
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');

  const load = useCallback(async () => {
    try {
      setSt(await hub.git(cwd));
    } catch (e) {
      setError(errorText(e));
    }
  }, [cwd]);

  useEffect(() => {
    void load();
    const t = setInterval(() => void load(), 5000);
    return () => clearInterval(t);
  }, [load]);

  const run = async (label: string, fn: () => Promise<GitState>) => {
    setBusy(label);
    setError('');
    try {
      setSt(await fn());
      return true;
    } catch (e) {
      setError(errorText(e));
      return false;
    } finally {
      setBusy(null);
    }
  };

  const files = st?.files ?? [];
  // Decided once, so a commit made meanwhile does not move the window under the hand.
  const [first, setFirst] = useState<'changes' | 'history' | null>(null);
  useEffect(() => {
    if (st?.isRepo) setFirst((f) => f ?? (st.files.length || !st.commits.length ? 'changes' : 'history'));
  }, [st]);
  const tab = picked ?? first ?? 'changes';
  const conflicts = files.filter((f) => f.label === 'Conflict').length;
  const op = st?.operation;
  const chosen = useMemo(() => files.filter((f) => !unchecked.has(f.path)), [files, unchecked]);
  const needsIdentity = st?.isRepo && (!st.userName || !st.userEmail);

  const commit = async () => {
    if (!chosen.length || !message.trim()) return;
    const all = chosen.length === files.length;
    const ok = await run('commit', () =>
      hub.gitCommit(cwd, message, all ? undefined : chosen.map((f) => f.path), needsIdentity ? { name: name.trim(), email: email.trim() } : undefined),
    );
    if (ok) {
      setMessage('');
      setUnchecked(new Set());
      setView(null);
    }
  };

  const show = async (f: GitFile) => {
    try {
      setView({ file: f, text: await hub.gitDiff(cwd, f.path, f.code) });
    } catch (e) {
      setView({ file: f, text: errorText(e) });
    }
  };

  const toggle = (p: string) =>
    setUnchecked((u) => {
      const n = new Set(u);
      if (n.has(p)) n.delete(p);
      else n.add(p);
      return n;
    });

  return (
    <Modal title={`Git: ${folderName(st?.root ?? cwd)}`} onClose={onClose} wide className="git-modal">
      <div className="git">
        {st === null && <p className="muted pad">Reading the project…</p>}
        {st && !st.available && <p className="form-error">{st.error ?? 'Git is not installed on this computer.'}</p>}

        {st?.notProject && (
          <div className="git-intro">
            <p>
              <strong>This instance is not in a project folder.</strong> It runs in {st.notProject} (<code>{cwd}</code>). Git, commits and publishing to GitHub work
              per project, so they are off here, and nothing from the rest of the computer is shown or uploaded.
            </p>
            <p className="muted">Start an instance in a project folder (New instance → pick a project) to use Git for that project.</p>
          </div>
        )}

        {st && st.available && !st.isRepo && !st.notProject && (
          <div className="git-intro">
            <p>
              <strong>This project doesn’t use Git yet.</strong> With Git, every commit is a saved point you can go back to, you see exactly what changed and
              who changed it, and parallel instances can each get their own working copy.
            </p>
            <p className="muted">
              Turning it on creates a <code>.git</code> folder and a <code>.gitignore</code> (skips node_modules, .env files and build output) in{' '}
              <code>{cwd}</code>. Nothing else in the project changes, and nothing is committed until you do it.
            </p>
            <button className="btn primary" disabled={busy !== null} onClick={() => void run('init', () => hub.gitInit(cwd))}>
              {busy === 'init' ? 'Turning on…' : 'Turn on Git for this project'}
            </button>
          </div>
        )}

        {st?.isRepo && (
          <>
            <div className="git-bar">
              <span className="branch">{st.branch ?? 'no branch'}</span>
              <span className="muted truncate" title={st.root}>
                {st.root}
              </span>
              <span className="git-bar-space" />
              {st.remote ? (
                <>
                  {!!st.behind && <span className="muted">{st.behind} behind</span>}
                  <button className="btn small" disabled={busy !== null || !st.ahead} onClick={() => void run('push', () => hub.gitPush(cwd))} title={st.remote}>
                    {busy === 'push' ? 'Pushing…' : st.ahead ? `Push ${st.ahead} ${st.ahead === 1 ? 'commit' : 'commits'}` : 'Up to date'}
                  </button>
                </>
              ) : null}
            </div>
            {op && (
              <div className="git-op" role="status">
                <MergeIcon />
                <div>
                  <strong>{OPERATION[op.kind]} in progress</strong>
                  {op.subject && <span>: {op.subject}</span>}
                  <br />
                  <span>
                    {conflicts
                      ? `${conflicts} ${conflicts === 1 ? 'file has' : 'files have'} a conflict: both sides changed the same lines. Choose what stays in ${conflicts === 1 ? 'it' : 'them'}, then commit.`
                      : op.kind === 'rebase'
                        ? 'It is finished in the terminal, with git rebase --continue.'
                        : 'No conflicts are left. Commit to finish it.'}
                  </span>
                </div>
              </div>
            )}
            <GithubSection cwd={cwd} st={st} onState={setSt} onAsk={onAsk} onSetup={onSetup} />

            <div className="tabs">
              <button className={tab === 'changes' ? 'on' : ''} onClick={() => setTab('changes')}>
                Changes {files.length > 0 && <span className="tab-count">{files.length}</span>}
              </button>
              <button className={tab === 'history' ? 'on' : ''} onClick={() => setTab('history')}>
                History
              </button>
            </div>

            {tab === 'changes' && (
              <div className="git-split">
                <div className="git-left">
                  {files.length === 0 ? (
                    <p className="muted pad">No changes since the last commit.</p>
                  ) : (
                    <div className="git-files">
                      <label className="git-file all">
                        <input
                          type="checkbox"
                          checked={unchecked.size === 0}
                          onChange={(e) => setUnchecked(e.target.checked ? new Set() : new Set(files.map((f) => f.path)))}
                        />
                        <span>All files</span>
                      </label>
                      {files.map((f) => (
                        <div key={f.path} className={`git-file ${view?.file.path === f.path ? 'on' : ''}`}>
                          <input type="checkbox" checked={!unchecked.has(f.path)} onChange={() => toggle(f.path)} aria-label={`Include ${f.path}`} />
                          <button className="git-file-name" onClick={() => void show(f)} title={f.path}>
                            <span className={`git-code c-${f.label.toLowerCase().replace(/\s+/g, '-')}`}>{f.label}</span>
                            <span className="truncate">{f.path}</span>
                          </button>
                        </div>
                      ))}
                    </div>
                  )}

                  {files.length > 0 && (
                    <div className="commit-box">
                      {needsIdentity && (
                        <div className="identity">
                          <p className="muted small">Git needs a name and email for commits. They are saved in your global Git settings.</p>
                          <div className="identity-row">
                            <input placeholder="Your name" value={name} onChange={(e) => setName(e.target.value)} />
                            <input placeholder="Email" value={email} onChange={(e) => setEmail(e.target.value)} />
                          </div>
                        </div>
                      )}
                      <textarea
                        rows={3}
                        placeholder="What changed, e.g. Fix login redirect on the sign-up page"
                        value={message}
                        onChange={(e) => setMessage(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
                            e.preventDefault();
                            void commit();
                          }
                        }}
                      />
                      <div className="commit-actions">
                        {onAskClaude && (
                          <button className="btn small ghost" onClick={onAskClaude} title="Types a request into this instance's terminal">
                            Let Claude commit
                          </button>
                        )}
                        <span className="hint">{isMac ? '⌘' : 'Ctrl'}+Enter</span>
                        <button
                          className="btn primary"
                          disabled={busy !== null || !chosen.length || !message.trim() || (needsIdentity && (!name.trim() || !email.trim()))}
                          onClick={() => void commit()}
                        >
                          {busy === 'commit' ? 'Committing…' : `Commit ${chosen.length} ${chosen.length === 1 ? 'file' : 'files'}`}
                        </button>
                      </div>
                    </div>
                  )}
                </div>
                <div className="git-right">
                  {view ? (
                    <>
                      <div className="diff-head truncate" title={view.file.path}>
                        {view.file.path}
                      </div>
                      <DiffView text={view.text} />
                    </>
                  ) : (
                    <p className="muted pad">{files.length ? 'Click a file to see what changed.' : ''}</p>
                  )}
                </div>
              </div>
            )}

            {tab === 'history' && <GitHistoryView cwd={cwd} st={st} onChanges={() => setTab('changes')} />}
          </>
        )}
        {error && <p className="form-error">{error}</p>}
      </div>
    </Modal>
  );
}
