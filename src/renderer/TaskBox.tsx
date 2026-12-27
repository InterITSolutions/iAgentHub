import { useEffect, useRef, useState, type KeyboardEvent, type RefObject } from 'react';
import { errorText, hub, isMac } from './api';
import { useDictating, useDictationState } from './Dictation';
import { mediaKind, mediaUrl } from './Media';

const MAX_FILES = 20;

/** The path of a file that was dropped, pasted or chosen; one without a path (from a browser) is saved first. */
const pathOf = async (f: File) => hub.pathForFile(f) || (await hub.saveDropped(f.name, new Uint8Array(await f.arrayBuffer())));
const nameOf = (p: string) => p.split(/[\\/]/).pop() || p;

/**
 * Where the first message of a new chat is written: typed or spoken, with files. While it is open, files dropped
 * anywhere on the window go here, not to the chat behind it.
 */
export function TaskBox({
  box,
  label,
  value,
  onChange,
  placeholder,
  rows = 3,
  autoFocus,
  files,
  onFiles,
  noFiles,
  onSubmit,
}: {
  box: RefObject<HTMLTextAreaElement | null>;
  label: string;
  value: string;
  onChange: (text: string) => void;
  placeholder?: string;
  rows?: number;
  autoFocus?: boolean;
  files?: string[];
  /** Without it, this box takes no files. */
  onFiles?: (change: (now: string[]) => string[]) => void;
  /** Why no files can be added now. */
  noFiles?: string;
  onSubmit: () => void;
}) {
  const dictation = useDictationState();
  const speaking = useDictating(box);
  const [over, setOver] = useState(false);
  const [note, setNote] = useState('');
  const chooser = useRef<HTMLInputElement>(null);
  const takes = !!onFiles;
  const live = useRef({ onFiles, noFiles });
  live.current = { onFiles, noFiles };

  const add = async (get: Promise<string[]>) => {
    setNote('');
    if (live.current.noFiles) return setNote(live.current.noFiles);
    try {
      const paths = (await get).filter(Boolean);
      live.current.onFiles?.((now) => {
        const all = [...new Set([...now, ...paths])];
        if (all.length > MAX_FILES) setNote(`At most ${MAX_FILES} files can go with the first message.`);
        return all.slice(0, MAX_FILES);
      });
    } catch (e) {
      setNote(errorText(e));
    }
  };
  const addRef = useRef(add);
  addRef.current = add;

  useEffect(() => {
    if (!takes) return;
    const has = (e: DragEvent) => !!e.dataTransfer?.types.includes('Files');
    const onOver = (e: DragEvent) => {
      if (!has(e)) return;
      e.preventDefault();
      e.stopPropagation();
      e.dataTransfer!.dropEffect = live.current.noFiles ? 'none' : 'copy';
      setOver(!live.current.noFiles);
    };
    const onLeave = (e: DragEvent) => {
      if (!e.relatedTarget) setOver(false);
    };
    const onDrop = (e: DragEvent) => {
      if (!has(e)) return;
      e.preventDefault();
      e.stopPropagation();
      setOver(false);
      const dropped = [...(e.dataTransfer?.files ?? [])];
      if (dropped.length) void addRef.current(Promise.all(dropped.map(pathOf)));
    };
    window.addEventListener('dragover', onOver, true);
    window.addEventListener('dragleave', onLeave, true);
    window.addEventListener('drop', onDrop, true);
    return () => {
      window.removeEventListener('dragover', onOver, true);
      window.removeEventListener('dragleave', onLeave, true);
      window.removeEventListener('drop', onDrop, true);
    };
  }, [takes]);

  // Closed while it listens: the words have nowhere to go any more.
  useEffect(() => () => void window.dispatchEvent(new Event('hub-dictate-gone')), []);

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      onSubmit();
    }
  };
  const speak = () => {
    if (!dictation?.ready) return setNote('Voice dictation is not set up yet: Settings → Voice dictation.');
    setNote('');
    box.current?.focus();
    window.dispatchEvent(new Event('hub-dictate'));
  };

  return (
    <div className="field">
      <span>{label}</span>
      <div className={`task-box ${over ? 'over' : ''} ${speaking ?? ''}`}>
        <textarea
          ref={box}
          rows={rows}
          autoFocus={autoFocus}
          value={value}
          placeholder={placeholder}
          aria-label={label}
          onChange={(e) => onChange(e.target.value)}
          onKeyDown={onKeyDown}
          onPaste={(e) => {
            if (!takes) return;
            const pasted = [...e.clipboardData.files];
            // Copied from Word or Excel there is a picture of the text as well: then the text is what was meant.
            const text = e.clipboardData.getData('text/plain');
            if (pasted.length && (!text || pasted.some((f) => hub.pathForFile(f)))) {
              e.preventDefault();
              void add(Promise.all(pasted.map(pathOf)));
            } else if (!text) {
              e.preventDefault();
              void add(hub.clipboardFiles());
            }
          }}
        />
        {!!files?.length && (
          <ul className="task-files" aria-label="Files">
            {files.map((f) => (
              <li key={f} title={f}>
                {mediaKind(f) === 'image' ? <img src={mediaUrl(f)} alt="" /> : <span className="task-ext">{/\.([a-z0-9]{1,5})$/i.exec(f)?.[1] ?? 'file'}</span>}
                <span className="task-name">{nameOf(f)}</span>
                <button type="button" aria-label={`Remove ${nameOf(f)}`} onClick={() => onFiles?.((now) => now.filter((x) => x !== f))}>
                  <svg width="10" height="10" viewBox="0 0 14 14"><path d="M3 3l8 8M11 3l-8 8" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" /></svg>
                </button>
              </li>
            ))}
          </ul>
        )}
        <div className="task-tools">
          <button
            type="button"
            className={`btn small ${speaking === 'recording' ? 'on' : ''}`}
            // Keeps the cursor where the words go.
            onMouseDown={(e) => e.preventDefault()}
            onClick={speak}
            disabled={speaking === 'working'}
            aria-pressed={speaking === 'recording'}
            title={dictation?.ready ? `Speak instead of typing (${dictation.hotkey})` : 'Set it up in Settings → Voice dictation'}
          >
            <svg width="13" height="13" viewBox="0 0 16 16" aria-hidden="true">
              <rect x="5.5" y="1.5" width="5" height="8.5" rx="2.5" fill={speaking === 'recording' ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth="1.4" />
              <path d="M3 7.5a5 5 0 0 0 10 0M8 12.5v2.2" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
            </svg>
            {speaking === 'recording' ? 'Stop' : speaking === 'working' ? 'Writing it…' : 'Dictate'}
          </button>
          {takes && (
            <>
              <button type="button" className="btn small" disabled={!!noFiles} onClick={() => chooser.current?.click()}>
                Add files…
              </button>
              <input
                ref={chooser}
                type="file"
                multiple
                hidden
                onChange={(e) => {
                  const chosen = [...(e.target.files ?? [])];
                  e.target.value = '';
                  if (chosen.length) void add(Promise.all(chosen.map(pathOf)));
                }}
              />
              <span className="muted">{noFiles ?? (over ? 'Drop them here' : `or drop them here, or paste with ${isMac ? '⌘V' : 'Ctrl+V'}`)}</span>
            </>
          )}
        </div>
        {note && <p className="form-error" role="alert">{note}</p>}
      </div>
    </div>
  );
}
