import { useEffect, useState } from 'react';
import type { HubSession, MovePreview, ProjectInfo } from '../shared/types';
import { errorText, hub } from './api';
import { Modal } from './Modals';
import { displayName } from './util';

/**
 * Move to a project: a chat goes on in a project. The files of a No project chat are copied there (the originals stay),
 * those of any other chat stay in its folder. A new chat with the same agent and model gets what was said, and this one is closed.
 */
export function MoveProjectModal({ chat, onClose, onMoved, initial, scratch }: { chat: HubSession; /** It is in No project, so its files can go along. */ scratch: boolean; onClose: () => void; onMoved: (id: string) => void; initial?: { project?: string; newProject?: string } }) {
  const [projects, setProjects] = useState<ProjectInfo[] | null>(null);
  const [kind, setKind] = useState<'project' | 'new'>(initial?.newProject ? 'new' : 'project');
  const [project, setProject] = useState(initial?.project ?? '');
  const [newName, setNewName] = useState(initial?.newProject ?? '');
  const [preview, setPreview] = useState<MovePreview | null>(null);
  const [off, setOff] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const label = displayName(chat);

  useEffect(() => {
    void hub
      .projects()
      .then((l) => {
        const sorted = [...l].sort((a, b) => b.mtime - a.mtime);
        setProjects(sorted);
        if (!sorted.length) setKind('new');
      })
      .catch(() => setProjects([]));
  }, []);

  const to = kind === 'new' ? (newName.trim() ? { newProject: newName.trim() } : null) : project ? { project } : null;
  const key = to ? JSON.stringify(to) : '';
  useEffect(() => {
    if (!to) {
      setPreview(null);
      return;
    }
    let live = true;
    const t = setTimeout(() => {
      hub
        .movePreview(chat.id, to)
        .then((p) => {
          if (!live) return;
          setPreview(p);
          setError('');
        })
        .catch((e) => {
          if (!live) return;
          setPreview(null);
          setError(errorText(e));
        });
    }, 250);
    return () => {
      live = false;
      clearTimeout(t);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, chat.id]);

  const go = async () => {
    if (!to || !preview) return;
    setBusy(true);
    setError('');
    try {
      const r = await hub.moveChat(chat.id, to, preview.files.filter((f) => !off.has(f)));
      onMoved(r.id);
      onClose();
    } catch (e) {
      setError(errorText(e));
      setBusy(false);
    }
  };
  const toggle = (f: string) =>
    setOff((o) => {
      const n = new Set(o);
      if (n.has(f)) n.delete(f);
      else n.add(f);
      return n;
    });
  const taken = preview ? preview.files.filter((f) => !off.has(f)).length : 0;

  return (
    <Modal title="Move to a project" onClose={() => !busy && onClose()} className="move-project">
      <div className="form">
        <p className="set-desc">
          {initial && <>Its agent asked to move it, as you told it. Check the project{scratch ? ' and the files' : ''}, then press Move.<br /></>}
          <b>{label}</b> goes on in a project: {scratch ? 'the files it made in No project are copied there, and a' : 'a'} new chat with the same agent gets what was said. This one is closed. {scratch ? 'The originals stay in No project.' : <>Its files are not copied: they stay in <code>{chat.cwd}</code>.</>}
        </p>
        <div className="field">
          <span>Into</span>
          <div className="segmented small" role="radiogroup" aria-label="Into which project">
            {(
              [
                ['project', 'Project'],
                ['new', 'New project'],
              ] as const
            ).map(([k, l]) => (
              <button type="button" key={k} role="radio" aria-checked={kind === k} className={kind === k ? 'on' : ''} onClick={() => setKind(k)} disabled={k === 'project' && !projects?.length}>
                {l}
              </button>
            ))}
          </div>
        </div>
        {kind === 'project' ? (
          <label className="field">
            <span>Project</span>
            <select value={project} onChange={(e) => setProject(e.target.value)} aria-label="Project">
              <option value="">{projects === null ? 'Loading…' : 'Choose a project'}</option>
              {(projects ?? []).map((p) => (
                <option key={p.path} value={p.path}>
                  {p.name}
                </option>
              ))}
            </select>
          </label>
        ) : (
          <label className="field">
            <span>Project name</span>
            <input autoFocus value={newName} onChange={(e) => setNewName(e.target.value)} placeholder="E.g. Backup scripts" spellCheck={false} maxLength={80} />
            <small className="muted">A folder with this name is made in your projects folder.</small>
          </label>
        )}
        {preview?.from && preview.creates && <p className="muted small">The project "{preview.folder}" is new: its folder is made when you move.</p>}
        {preview && !preview.from && (
          <div className="field">
            <span>Files to copy</span>
            {preview.files.length ? (
              <div className="move-files">
                {preview.files.map((f) => (
                  <label className="check" key={f}>
                    <input type="checkbox" checked={!off.has(f)} onChange={() => toggle(f)} />
                    <span className="truncate">{f}</span>
                  </label>
                ))}
              </div>
            ) : (
              <p className="muted small">It made no files in No project.</p>
            )}
            {preview.more && <p className="muted small">More files were left out: too many or too large to copy.</p>}
            {preview.creates && <p className="muted small">The project "{preview.folder}" is new: its folder is made when you move.</p>}
            <p className="muted small">A file that is already in the project is not overwritten.</p>
          </div>
        )}
        {error && <p className="form-error">{error}</p>}
        <div className="form-actions">
          <button type="button" className="btn ghost" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button type="button" className="btn primary" onClick={() => void go()} disabled={busy || !preview}>
            {busy ? 'Moving…' : preview?.files.length ? `Move and copy ${taken === 1 ? '1 file' : `${taken} files`}` : 'Move'}
          </button>
        </div>
      </div>
    </Modal>
  );
}
