import { useCallback, useEffect, useRef, useState } from 'react';
import type * as Monaco from 'monaco-editor';
import type { FileContent, GitState, HubSession, MediaFile, UndoStep } from '../shared/types';
import { MediaStrip, mediaKind, mediaUrl } from './Media';
import { errorText, hub, isMac } from './api';
import { ConfirmButton } from './ui';
import { timeAgo } from './util';
import { AGENT_LABEL, asAgent } from '../shared/agents';

const SEP = hub.platform === 'win32' ? '\\' : '/';

export function joinPath(root: string, rel: string) {
  return root.replace(/[\\/]+$/, '') + SEP + rel.replace(/[\\/]/g, SEP);
}

function samePath(a: string, b: string) {
  return hub.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
}

function baseName(p: string) {
  return p.split(/[\\/]/).pop() || p;
}

/** Folder part relative to the project, e.g. "src/main". */
function relDir(p: string, root: string) {
  let r = p;
  const lowP = hub.platform === 'win32' ? p.toLowerCase() : p;
  const lowR = (hub.platform === 'win32' ? root.toLowerCase() : root).replace(/[\\/]+$/, '');
  if (lowR && lowP.startsWith(lowR + SEP)) r = p.slice(lowR.length + 1);
  const parts = r.split(/[\\/]/);
  parts.pop();
  return parts.join('/');
}

function FileRow({ path, root, badge, badgeKind, meta, active, disabled, onOpen }: { path: string; root: string; badge: string; badgeKind: string; meta?: string; active: boolean; disabled?: boolean; onOpen: () => void }) {
  const dir = relDir(path, root);
  const kind = mediaKind(path);
  return (
    <button className={`file-row ${active ? 'on' : ''}`} onClick={onOpen} disabled={disabled} title={path}>
      {kind === 'image' && !disabled && <img className="file-thumb" src={mediaUrl(path)} alt="" loading="lazy" draggable={false} />}
      {kind && kind !== 'image' && (
        <span className="file-thumb glyph" aria-hidden="true">
          {kind === 'video' ? <svg width="9" height="9" viewBox="0 0 10 10"><path d="M2 1l7 4-7 4z" fill="currentColor" /></svg> : '♪'}
        </span>
      )}
      <span className="file-main">
        <span className="file-name truncate">{baseName(path)}</span>
        {dir && <span className="file-dir truncate">{dir}</span>}
      </span>
      <span className={`file-badge k-${badgeKind}`}>{badge}</span>
      {meta && <span className="file-time">{meta}</span>}
    </button>
  );
}

/** What each request changed, and a way to take one back. Claude Code only: Codex does not say before it edits. */
function StepsSection({ s, onChanged }: { s: HubSession; onChanged: () => void }) {
  const [steps, setSteps] = useState<UndoStep[]>([]);
  const [err, setErr] = useState('');
  const changedKey = s.changedFiles?.[0]?.at;
  useEffect(() => {
    setErr('');
    void hub.undoSteps(s.id).then(setSteps, () => setSteps([]));
  }, [s.id, changedKey, s.status]);
  if (s.agent === 'codex' || steps.length === 0) return null;
  return (
    <section>
      <h4>
        Steps <span className="count">{steps.length}</span>
      </h4>
      {err && <p className="files-empty err">{err}</p>}
      {steps.map((st) => (
        <div key={st.id} className={`step-row ${st.undone ? 'undone' : ''}`}>
          <div className="step-text" title={`${st.prompt}\n\n${st.files.map((f) => `${f.kind === 'new' ? 'New' : 'Edited'}: ${f.path}`).join('\n')}`}>
            <span className="step-title truncate">
              {st.undo ? 'Undone: ' : ''}
              {st.prompt.split('\n')[0] || 'Changes'}
            </span>
            <small>
              {st.files.length === 1 ? baseName(st.files[0].path) : `${st.files.length} files`}, {timeAgo(st.at)}
              {st.undone ? ', undone' : ''}
            </small>
          </div>
          {!st.undone && (
            <ConfirmButton
              label={st.undo ? 'Redo' : 'Undo'}
              confirmLabel={st.files.length === 1 ? 'Put 1 file back?' : `Put ${st.files.length} files back?`}
              title="Puts the files back as they were before this request. Files it created go to the Recycle Bin. Only edits made with the editing tools are known, not what a command changed."
              disabled={s.status === 'working'}
              onConfirm={() => {
                setErr('');
                void hub
                  .undoStep(s.id, st.id)
                  .then((l) => {
                    setSteps(l);
                    onChanged();
                  })
                  .catch((e) => setErr(errorText(e)));
              }}
            />
          )}
        </div>
      ))}
    </section>
  );
}

export function FilesPanel({ s, folder, openPath, onOpen, onClose }: { s: HubSession; folder: string; openPath: string | null; onOpen: (p: string) => void; onClose: () => void }) {
  const [git, setGit] = useState<GitState | null>(null);
  const [err, setErr] = useState('');
  const [media, setMedia] = useState<MediaFile[]>([]);

  // Images, videos and sounds made since shortly before this instance started, also by scripts the agent ran.
  const since = s.createdAt - 10 * 60_000;
  const loadMedia = useCallback(async () => {
    try {
      setMedia(await hub.recentMedia(folder, since));
    } catch {
      /* the folder may be gone */
    }
  }, [folder, since]);

  useEffect(() => {
    void loadMedia();
    const t = setInterval(() => void loadMedia(), 6000);
    return () => clearInterval(t);
  }, [loadMedia]);

  const load = useCallback(async () => {
    try {
      setGit(await hub.git(folder));
    } catch (e) {
      setErr(errorText(e));
    }
  }, [folder]);

  useEffect(() => {
    void load();
    const t = setInterval(() => void load(), 5000);
    return () => clearInterval(t);
  }, [load]);

  // Claude's changes usually show up in git a moment later.
  const changedKey = s.changedFiles?.[0]?.at;
  useEffect(() => {
    if (changedKey) {
      void load();
      void loadMedia();
    }
  }, [changedKey, load, loadMedia]);
  const agent = AGENT_LABEL[asAgent(s.agent)];

  const changed = s.changedFiles ?? [];
  const root = git?.root ?? folder;
  return (
    <aside className="files-panel">
      <div className="files-head">
        <span>Files</span>
        <button className="icon-btn subtle" onClick={onClose} title="Hide files" aria-label="Hide files">
          <svg width="12" height="12" viewBox="0 0 14 14"><path d="M3 3l8 8M11 3l-8 8" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" /></svg>
        </button>
      </div>
      <div className="files-scroll">
        {media.length > 0 && (
          <section>
            <h4>
              Images and videos <span className="count">{media.length}</span>
            </h4>
            <MediaStrip files={media} openPath={openPath} onOpen={onOpen} />
          </section>
        )}
        <section>
          <h4>
            Changed by {agent} <span className="count">{changed.length || ''}</span>
          </h4>
          {changed.length === 0 && <p className="files-empty">Files {agent} creates or edits in this instance appear here.</p>}
          {changed.map((f) => (
            <FileRow
              key={f.path}
              path={f.path}
              root={folder}
              badge={f.kind === 'new' ? 'New' : 'Edited'}
              badgeKind={f.kind}
              meta={timeAgo(f.at)}
              active={!!openPath && samePath(openPath, f.path)}
              onOpen={() => onOpen(f.path)}
            />
          ))}
        </section>
        <StepsSection s={s} onChanged={() => void load()} />
        <section>
          <h4>
            Git changes <span className="count">{git?.isRepo ? git.files.length || '' : ''}</span>
          </h4>
          {err && <p className="files-empty err">{err}</p>}
          {git && !git.available && <p className="files-empty">Git is not installed. Settings → Setup installs it.</p>}
          {git?.notProject && (
            <p className="files-empty">
              This instance runs in {git.notProject}, not in a project folder, so the Git of your projects is not shown here, even when the agent works on them. Start
              the instance in the project&apos;s folder (Projects on the left, or New instance) to see its Git. The list above shows only the files this conversation
              changed.
            </p>
          )}
          {git && git.available && !git.isRepo && !git.notProject && (
            <div className="files-empty">
              <p>Not tracked by Git, so there is nothing to commit yet.</p>
              <button className="btn small" onClick={() => void hub.gitInit(folder).then(setGit, (e) => setErr(errorText(e)))}>
                Turn on Git
              </button>
            </div>
          )}
          {git?.isRepo && git.files.length === 0 && <p className="files-empty">Nothing changed since the last commit.</p>}
          {git?.isRepo &&
            git.files.map((f) => {
              const full = joinPath(root, f.path);
              return (
                <FileRow
                  key={f.path}
                  path={full}
                  root={root}
                  badge={f.label}
                  badgeKind={f.label.toLowerCase().replace(/\s+/g, '-')}
                  active={!!openPath && samePath(openPath, full)}
                  disabled={f.label === 'Deleted'}
                  onOpen={() => onOpen(full)}
                />
              );
            })}
        </section>
      </div>
    </aside>
  );
}

type MonacoNS = typeof Monaco;
let monacoPromise: Promise<{ monaco: MonacoNS; languageFor: (f: string) => string }> | null = null;
function loadMonaco() {
  monacoPromise ??= import('./monaco');
  return monacoPromise;
}

export function EditorPane({ sessionId, path, fontSize, onAsk, onClose }: { sessionId: string; path: string; fontSize: number; onAsk?: (text: string) => void; onClose: () => void }) {
  const host = useRef<HTMLDivElement>(null);
  const editorRef = useRef<Monaco.editor.IStandaloneCodeEditor | null>(null);
  const diffRef = useRef<Monaco.editor.IStandaloneDiffEditor | null>(null);
  const modelRef = useRef<Monaco.editor.ITextModel | null>(null);
  const baseModelRef = useRef<Monaco.editor.ITextModel | null>(null);
  const savedText = useRef('');
  const fileRef = useRef<FileContent | null>(null);
  const [file, setFile] = useState<FileContent | null>(null);
  const [dirty, setDirty] = useState(false);
  const [diff, setDiff] = useState(false);
  const [noBase, setNoBase] = useState(false);
  const [error, setError] = useState('');
  const [outside, setOutside] = useState(false);
  const [saving, setSaving] = useState(false);
  const [hasSel, setHasSel] = useState(false);
  const dirtyRef = useRef(false);
  dirtyRef.current = dirty;

  const saveRef = useRef<() => void>(() => {});

  // Load the file and build the model.
  useEffect(() => {
    let gone = false;
    setError('');
    setDiff(false);
    setOutside(false);
    setDirty(false);
    void (async () => {
      try {
        const [{ monaco, languageFor }, fc] = await Promise.all([loadMonaco(), hub.readFile(path)]);
        if (gone) return;
        fileRef.current = fc;
        setFile(fc);
        if (fc.unsupported) return;
        savedText.current = fc.content;
        modelRef.current?.dispose();
        const model = monaco.editor.createModel(fc.content, languageFor(path));
        modelRef.current = model;
        model.onDidChangeContent(() => setDirty(model.getValue() !== savedText.current));
      } catch (e) {
        if (!gone) setError(errorText(e));
      }
    })();
    return () => {
      gone = true;
    };
  }, [path]);

  // Create the plain or the diff editor for the current model.
  useEffect(() => {
    if (!file || file.unsupported || !host.current || !modelRef.current) return;
    let gone = false;
    void (async () => {
      const { monaco, languageFor } = await loadMonaco();
      if (gone || !host.current || !modelRef.current) return;
      const opts = {
        theme: 'hub',
        automaticLayout: true,
        fontSize,
        fontFamily: "'JetBrains Mono', Consolas, monospace",
        minimap: { enabled: false },
        scrollBeyondLastLine: false,
        renderWhitespace: 'selection' as const,
        tabSize: 2,
      };
      if (diff) {
        const base = await hub.fileBase(sessionId, path);
        if (gone) return;
        setNoBase(base === null);
        baseModelRef.current?.dispose();
        baseModelRef.current = monaco.editor.createModel(base ?? '', languageFor(path));
        const d = monaco.editor.createDiffEditor(host.current, { ...opts, renderSideBySide: host.current.clientWidth > 700, originalEditable: false });
        d.setModel({ original: baseModelRef.current, modified: modelRef.current });
        d.getModifiedEditor().addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => saveRef.current());
        diffRef.current = d;
      } else {
        const ed = monaco.editor.create(host.current, { ...opts, model: modelRef.current });
        ed.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => saveRef.current());
        ed.onDidChangeCursorSelection(() => setHasSel(!(ed.getSelection()?.isEmpty() ?? true)));
        editorRef.current = ed;
        ed.focus();
      }
    })();
    return () => {
      gone = true;
      editorRef.current?.dispose();
      editorRef.current = null;
      diffRef.current?.dispose();
      diffRef.current = null;
    };
  }, [file, diff, sessionId, path]);

  useEffect(() => {
    editorRef.current?.updateOptions({ fontSize });
    diffRef.current?.updateOptions({ fontSize });
  }, [fontSize]);

  useEffect(
    () => () => {
      modelRef.current?.dispose();
      baseModelRef.current?.dispose();
    },
    [],
  );

  const reload = useCallback(async () => {
    try {
      const fc = await hub.readFile(path);
      fileRef.current = fc;
      savedText.current = fc.content;
      const m = modelRef.current;
      if (m && !fc.unsupported && m.getValue() !== fc.content) {
        // Keep the undo history and the cursor.
        m.pushEditOperations([], [{ range: m.getFullModelRange(), text: fc.content }], () => null);
      }
      setDirty(false);
      setOutside(false);
    } catch (e) {
      setError(errorText(e));
    }
  }, [path]);

  // Notice changes on disk, e.g. when Claude edits the open file.
  useEffect(() => {
    const t = setInterval(async () => {
      const fc = fileRef.current;
      if (!fc || fc.unsupported) return;
      const m = await hub.fileMtime(path);
      if (!m || Math.abs(m - fc.mtime) <= 1) return;
      if (dirtyRef.current) setOutside(true);
      else void reload();
    }, 1500);
    return () => clearInterval(t);
  }, [path, reload]);

  const save = async () => {
    const m = modelRef.current;
    if (!m || saving) return;
    setSaving(true);
    setError('');
    try {
      const fc = await hub.writeFile(path, m.getValue(), fileRef.current?.mtime);
      fileRef.current = fc;
      savedText.current = fc.content;
      setDirty(m.getValue() !== fc.content);
      setOutside(false);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setSaving(false);
    }
  };
  saveRef.current = () => void save();

  const ask = () => {
    if (!onAsk) return;
    const ed = editorRef.current ?? diffRef.current?.getModifiedEditor();
    const sel = ed?.getSelection();
    const m = modelRef.current;
    if (ed && sel && m && !sel.isEmpty()) {
      const text = m.getValueInRange(sel);
      const a = sel.startLineNumber;
      const b = sel.endColumn === 1 && sel.endLineNumber > a ? sel.endLineNumber - 1 : sel.endLineNumber;
      onAsk(`In ${path}, ${a === b ? `line ${a}` : `lines ${a}-${b}`}:\n\`\`\`\n${text.replace(/\n$/, '')}\n\`\`\`\n`);
    } else onAsk(`About the file ${path}: `);
  };

  return (
    <section className="editor-pane">
      <div className="editor-head">
        <span className="editor-name truncate" title={path}>
          {dirty && <i className="dirty-dot" title="Not saved" />}
          {baseName(path)}
        </span>
        <span className="editor-space" />
        <div className="editor-actions">
          {file && !file.unsupported && (
            <>
              {onAsk && (
                <button className="btn small ghost" onClick={ask} title="Writes the selected code into the terminal, so you only add what to change">
                  {hasSel ? 'Ask Claude about this' : 'Ask Claude'}
                </button>
              )}
              <button className={`btn small ghost ${diff ? 'on' : ''}`} onClick={() => setDiff((d) => !d)}>
                {diff ? 'Hide changes' : 'Show changes'}
              </button>
              <button className="btn small primary" disabled={!dirty || saving} onClick={() => void save()} title={`${isMac ? '⌘' : 'Ctrl'}+S`}>
                {saving ? 'Saving…' : dirty ? 'Save' : 'Saved'}
              </button>
            </>
          )}
          <button className="btn small ghost" onClick={() => void hub.openFolder(path)} title="Open with the program Windows uses for this file">
            Open outside
          </button>
          <button className="icon-btn subtle" onClick={onClose} title="Close file" aria-label="Close file">
            <svg width="12" height="12" viewBox="0 0 14 14"><path d="M3 3l8 8M11 3l-8 8" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" /></svg>
          </button>
        </div>
      </div>
      {outside && (
        <div className="editor-bar warn">
          This file changed on disk (maybe Claude edited it) while you have unsaved edits.
          <button className="btn small" onClick={() => void reload()}>
            Load the new version
          </button>
          <button className="btn small ghost" onClick={() => setOutside(false)}>
            Keep mine
          </button>
        </div>
      )}
      {diff && noBase && <div className="editor-bar">No earlier version is known: the file is not in Git and Claude did not change it in this run.</div>}
      {diff && !noBase && <div className="editor-bar">Left: before Claude's changes (or the last commit). Right: now, and you can edit it.</div>}
      {error && <div className="editor-bar err">{error}</div>}
      {file?.unsupported && <div className="editor-empty">{file.unsupported}</div>}
      {!file && !error && <div className="editor-empty">Opening…</div>}
      <div ref={host} className="editor-host" style={{ display: file && !file.unsupported ? 'block' : 'none' }} />
    </section>
  );
}
