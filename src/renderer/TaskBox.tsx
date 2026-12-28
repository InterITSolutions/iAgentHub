import { useEffect, useRef, useState, type KeyboardEvent, type RefObject } from 'react';
import { errorText, hub, isMac } from './api';
import { useDictating, useDictationState } from './Dictation';
import { mediaKind, mediaUrl } from './Media';

const MAX_FILES = 20;

/** The path of a file that was dropped, pasted or chosen; one without a path (from a browser) is saved first. */
const pathOf = async (f: File) => {
  const p = hub.pathForFile(f);
  if (p) return p;
  if (f.size > 200 * 1024 * 1024) throw new Error(`${f.name} is larger than 200 MB, so it can not be added.`);
  return hub.saveDropped(f.name, new Uint8Array(await f.arrayBuffer()));
};
const nameOf = (p: string) => p.split(/[\\/]/).pop() || p;

export interface TaskFiles {
  list: string[];
  /** Adds files that may still have to be saved; says what went wrong, or nothing. */
  add: (get: Promise<string>[] | Promise<string[]>) => Promise<string>;
  remove: (file: string) => void;
  /** All files, once the last one is saved. Asked as soon as Start is pressed, before waiting for anything else. Throws when one of those could not be, so the chat does not start without it. */
  ready: () => Promise<string[]>;
}

/** The files of a first message. */
export function useTaskFiles(): TaskFiles {
  const [list, setList] = useState<string[]>([]);
  const own = useRef<TaskFiles | null>(null);
  if (!own.current) {
    let all: string[] = [];
    const saving = new Set<Promise<string>>();
    const set = (l: string[]) => setList((all = l));
    const take = async (get: Promise<string>[] | Promise<string[]>) => {
      const got = Array.isArray(get) ? await Promise.allSettled(get) : await get.then((l) => l.map((value) => ({ status: 'fulfilled' as const, value })), (reason: unknown) => [{ status: 'rejected' as const, reason }]);
      const next = [...new Set([...all, ...got.flatMap((g) => (g.status === 'fulfilled' && g.value ? [g.value] : []))])];
      set(next.slice(0, MAX_FILES));
      const failed = got.find((g) => g.status === 'rejected');
      if (failed) return errorText(failed.reason);
      return next.length > MAX_FILES ? `At most ${MAX_FILES} files can go with the first message.` : '';
    };
    own.current = {
      list,
      add: (get) => {
        const p = take(get);
        saving.add(p);
        void p.finally(() => saving.delete(p));
        return p;
      },
      remove: (file) => set(all.filter((x) => x !== file)),
      ready: async () => {
        while (saving.size) {
          const wrong = (await Promise.all(saving)).find(Boolean);
          if (wrong) throw new Error(wrong);
        }
        return all;
      },
    };
  }
  return { ...own.current, list };
}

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
  /** Without it, this box takes no files. */
  files?: TaskFiles;
  /** Why no files can be added now. */
  noFiles?: string;
  onSubmit: () => void;
}) {
  const dictation = useDictationState();
  const speaking = useDictating(box);
  const [over, setOver] = useState(false);
  const [note, setNote] = useState('');
  const chooser = useRef<HTMLInputElement>(null);
  const takes = !!files;
  const live = useRef({ files, noFiles });
  live.current = { files, noFiles };

  const add = async (get: () => Promise<string>[] | Promise<string[]>) => {
    const { files: to, noFiles: no } = live.current;
    setNote(no ?? '');
    if (to && !no) setNote(await to.add(get()));
  };
  const addRef = useRef(add);
  addRef.current = add;

  useEffect(() => {
    if (!takes) return;
    // With another window open over this one, the files are not for this one.
    const has = (e: DragEvent) => !!e.dataTransfer?.types.includes('Files') && [...document.querySelectorAll('.scrim')].pop() === box.current?.closest('.scrim');
    const onOver = (e: DragEvent) => {
      if (!has(e)) return setOver(false);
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
      if (dropped.length) void addRef.current(() => dropped.map(pathOf));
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
              void add(() => pasted.map(pathOf));
            } else if (!text) {
              e.preventDefault();
              void add(() => hub.clipboardFiles());
            }
          }}
        />
        {!!files?.list.length && (
          <ul className="task-files" aria-label="Files">
            {files.list.map((f) => (
              <li key={f} title={f}>
                {mediaKind(f) === 'image' ? <img src={mediaUrl(f)} alt="" /> : <span className="task-ext">{/\.([a-z0-9]{1,5})$/i.exec(f)?.[1] ?? 'file'}</span>}
                <span className="task-name">{nameOf(f)}</span>
                <button type="button" aria-label={`Remove ${nameOf(f)}`} onClick={() => files.remove(f)}>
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
            {speaking === 'recording' ? 'Stop' : speaking === 'starting' ? 'Opening the microphone…' : speaking === 'working' ? 'Writing it…' : 'Dictate'}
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
                  if (chosen.length) void add(() => chosen.map(pathOf));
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
