import { useCallback, useEffect, useState } from 'react';
import type { GithubState, GitState, RemoteInfo, SecretFinding } from '../shared/types';
import { errorText, hub } from './api';
import { ConfirmButton } from './ui';
import { folderName } from './util';

const VISIBILITY_REQUEST =
  'Look at this project and tell me whether its GitHub repository should be private or public. Consider: does it contain company or customer data, keys, passwords, internal business logic, or anything not meant for others; or is it a general tool that could be open source? Give a short recommendation with reasons. Do not change anything.';

function safeName(s: string) {
  return s
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^A-Za-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 100);
}

/** Publishing to GitHub and the repository's visibility, shown in the Git window. */
export function GithubSection({ cwd, st, onState, onAsk, onSetup }: { cwd: string; st: GitState; onState: (s: GitState) => void; onAsk?: (text: string) => void; onSetup: () => void }) {
  const [gh, setGh] = useState<GithubState | null>(null);
  const [remote, setRemote] = useState<RemoteInfo | null | undefined>(undefined);
  const [open, setOpen] = useState(false);
  const [name, setName] = useState(safeName(folderName(st.root ?? cwd)));
  const [desc, setDesc] = useState('');
  const [vis, setVis] = useState<'private' | 'public'>('private');
  const [findings, setFindings] = useState<SecretFinding[] | null>(null);
  const [accept, setAccept] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    try {
      const [g, r] = await Promise.all([hub.github(), hub.remoteInfo(cwd)]);
      setGh(g);
      setRemote(r);
    } catch (e) {
      setError(errorText(e));
    }
  }, [cwd]);

  useEffect(() => {
    void load();
  }, [load, st.remote]);

  const scan = async () => {
    setFindings(null);
    setAccept(false);
    try {
      setFindings(await hub.secretScan(cwd));
    } catch (e) {
      setError(errorText(e));
    }
  };

  const startPublish = () => {
    setOpen(true);
    void scan();
  };

  const publish = async () => {
    setBusy('publish');
    setError('');
    try {
      onState(await hub.githubPublish(cwd, name, vis, desc));
      setOpen(false);
      await load();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(null);
    }
  };

  const changeVis = async (v: 'private' | 'public') => {
    setBusy('vis');
    setError('');
    try {
      setRemote(await hub.setVisibility(cwd, v));
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(null);
    }
  };

  if (!gh) return null;

  if (remote) {
    const isGh = /github\.com/i.test(remote.url);
    return (
      <div className="gh-bar">
        <span className="muted truncate" title={remote.url}>
          {remote.url}
        </span>
        {remote.visibility && <span className={`badge ${remote.visibility === 'public' ? 'warn' : 'ok'}`}>{remote.visibility === 'public' ? 'Public: anyone can see it' : 'Private: only you and people you invite'}</span>}
        <span className="git-bar-space" />
        {isGh && remote.visibility === 'public' && (
          <ConfirmButton label="Make private" confirmLabel="Hide it from everyone else?" disabled={!!busy} onConfirm={() => void changeVis('private')} />
        )}
        {isGh && remote.visibility === 'private' && (
          <ConfirmButton label="Make public" confirmLabel="Anyone will see all code and history. Sure?" danger disabled={!!busy} onConfirm={() => void changeVis('public')} />
        )}
        {/^https?:/i.test(remote.url) && (
          <button className="btn small ghost" onClick={() => void hub.openExternal(remote.url.replace(/\.git$/, ''))}>
            Open on GitHub
          </button>
        )}
        {error && <div className="git-error">{error}</div>}
      </div>
    );
  }

  if (!gh.ghInstalled || !gh.loggedIn) {
    return (
      <div className="gh-bar">
        <span className="muted">Only on this computer. To keep a copy on GitHub, connect your GitHub account.</span>
        <span className="git-bar-space" />
        <button className="btn small" onClick={onSetup}>
          {gh.ghInstalled ? 'Connect GitHub' : 'Set up GitHub'}
        </button>
      </div>
    );
  }

  const risky = (findings?.length ?? 0) > 0;
  return (
    <div className="gh-publish">
      {!open ? (
        <div className="gh-bar">
          <span className="muted">Only on this computer. Publish it to your GitHub account ({gh.login}) to keep a copy there.</span>
          <span className="git-bar-space" />
          {onAsk && (
            <button className="btn small ghost" onClick={() => onAsk(VISIBILITY_REQUEST)} title="Claude looks at the project and recommends private or public">
              Let Claude decide
            </button>
          )}
          <button className="btn small primary" onClick={startPublish}>
            Publish to GitHub
          </button>
        </div>
      ) : (
        <div className="gh-form">
          <div className="gh-form-row">
            <label>
              Name on GitHub
              <input value={name} onChange={(e) => setName(safeName(e.target.value) || e.target.value)} />
            </label>
            <label className="grow">
              Description (optional)
              <input value={desc} onChange={(e) => setDesc(e.target.value)} placeholder="What the project is" />
            </label>
          </div>
          <div className="vis-choice" role="radiogroup">
            <button role="radio" aria-checked={vis === 'private'} className={vis === 'private' ? 'on' : ''} onClick={() => setVis('private')}>
              <strong>Private</strong>
              <span>Only you, and people you invite, see it. Right for company projects, customer data and anything internal.</span>
            </button>
            <button role="radio" aria-checked={vis === 'public'} className={vis === 'public' ? 'on warn' : ''} onClick={() => setVis('public')}>
              <strong>Public</strong>
              <span>Anyone on the internet sees all the code and its whole history. Only for open source.</span>
            </button>
          </div>
          {findings === null && <p className="muted small">Checking the files for passwords and keys…</p>}
          {findings && !risky && <p className="ok-line">No passwords, keys or .env files found in the files that would be uploaded.</p>}
          {risky && (
            <div className="secret-box">
              <strong>
                {findings!.length} {findings!.length === 1 ? 'file looks' : 'files look'} like {findings!.length === 1 ? 'it holds' : 'they hold'} secrets or private data:
              </strong>
              <ul>
                {findings!.map((f) => (
                  <li key={f.file}>
                    <code>{f.file}</code> {f.reason}
                  </li>
                ))}
              </ul>
              <p className="muted small">Best: add them to .gitignore and remove them from Git before publishing. Keys that were ever pushed should be changed.</p>
              <label className="check">
                <input type="checkbox" checked={accept} onChange={(e) => setAccept(e.target.checked)} /> I checked these files and want to publish anyway
              </label>
            </div>
          )}
          {!st.commits.length && <p className="form-error">Make the first commit before publishing, so there is something to upload.</p>}
          <div className="commit-actions">
            <button className="btn small ghost" onClick={() => void scan()}>
              Check again
            </button>
            <span className="git-bar-space" />
            <button className="btn ghost" onClick={() => setOpen(false)}>
              Cancel
            </button>
            <button
              className={`btn ${vis === 'public' ? 'danger' : 'primary'}`}
              disabled={!!busy || findings === null || (risky && !accept) || !st.commits.length || !name}
              onClick={() => void publish()}
            >
              {busy === 'publish' ? 'Publishing…' : vis === 'public' ? 'Publish publicly' : 'Publish privately'}
            </button>
          </div>
          {error && <div className="git-error">{error}</div>}
        </div>
      )}
    </div>
  );
}
