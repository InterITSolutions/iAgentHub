import { useCallback, useEffect, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type WheelEvent as ReactWheelEvent } from 'react';
import { errorText, hub } from './api';
import { timeAgo } from './util';
import { mediaKind } from './mediaKinds';

export { mediaKind, MEDIA_EXT, type MediaKind } from './mediaKinds';

/** The address the preview loads a local file from; `v` makes it load again after the file changes. */
export function mediaUrl(p: string, v?: number) {
  return `hubmedia://file/?p=${encodeURIComponent(p)}${v ? `&v=${Math.round(v)}` : ''}`;
}

function baseName(p: string) {
  return p.split(/[\\/]/).pop() || p;
}

export function sizeText(n: number) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
  return `${(n / 1024 / 1024).toFixed(n < 10 * 1024 * 1024 ? 1 : 0)} MB`;
}

function durationText(s: number) {
  if (!Number.isFinite(s)) return '';
  const m = Math.floor(s / 60);
  const r = Math.round(s % 60);
  return `${m}:${String(r).padStart(2, '0')}`;
}

const CloseIcon = () => (
  <svg width="12" height="12" viewBox="0 0 14 14"><path d="M3 3l8 8M11 3l-8 8" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" /></svg>
);

interface View {
  /** null: fit the image into the pane. */
  scale: number | null;
  x: number;
  y: number;
}

/** Shows an image, a video or a sound next to the terminal, and loads it again when the file changes. */
export function MediaPane({ path, agent, onAsk, onClose }: { path: string; agent: string; onAsk?: (text: string) => void; onClose: () => void }) {
  const kind = mediaKind(path) ?? 'image';
  // Paths to other computers (\\server\share) are not opened from here.
  const remote = /^[\\/]{2}/.test(path);
  const [stat, setStat] = useState<{ mtime: number; size: number } | null>(null);
  const [missing, setMissing] = useState(false);
  const [failed, setFailed] = useState(false);
  const [natural, setNatural] = useState<{ w: number; h: number } | null>(null);
  const [duration, setDuration] = useState(0);
  const [view, setView] = useState<View>({ scale: null, x: 0, y: 0 });
  const [box, setBox] = useState({ w: 0, h: 0 });
  const [note, setNote] = useState('');
  const stageRef = useRef<HTMLDivElement>(null);
  const imgRef = useRef<HTMLImageElement>(null);
  const drag = useRef<{ x: number; y: number; ox: number; oy: number; moved: boolean } | null>(null);

  // Size and change time; checked again every 1.5 s, so a new version shows up by itself.
  useEffect(() => {
    let gone = false;
    setStat(null);
    setMissing(false);
    setFailed(false);
    setNatural(null);
    setView({ scale: null, x: 0, y: 0 });
    const check = async () => {
      const st = await hub.fileStat(path).catch(() => null);
      if (gone) return;
      if (!st) {
        setMissing(true);
        return;
      }
      setMissing(false);
      setStat((cur) => {
        if (cur && Math.abs(cur.mtime - st.mtime) <= 1 && cur.size === st.size) return cur;
        setFailed(false);
        return st;
      });
    };
    void check();
    const t = setInterval(() => void check(), 1500);
    return () => {
      gone = true;
      clearInterval(t);
    };
  }, [path]);

  useLayoutEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setBox({ w: el.clientWidth, h: el.clientHeight }));
    ro.observe(el);
    setBox({ w: el.clientWidth, h: el.clientHeight });
    return () => ro.disconnect();
  }, [kind]);

  useEffect(() => {
    if (!note) return;
    const t = setTimeout(() => setNote(''), 2500);
    return () => clearTimeout(t);
  }, [note]);

  const fitScale = natural && box.w && box.h ? Math.min(1, (box.w - 32) / natural.w, (box.h - 32) / natural.h) : 1;
  const scale = view.scale ?? fitScale;

  const zoomAt = useCallback(
    (next: number, mx?: number, my?: number) => {
      const s = Math.min(32, Math.max(0.02, next));
      setView((v) => {
        const cur = v.scale ?? fitScale;
        const cx = mx ?? box.w / 2;
        const cy = my ?? box.h / 2;
        const dx = cx - (box.w / 2 + v.x);
        const dy = cy - (box.h / 2 + v.y);
        const k = s / cur;
        return { scale: s, x: cx - box.w / 2 - dx * k, y: cy - box.h / 2 - dy * k };
      });
    },
    [box, fitScale],
  );

  const fit = () => setView({ scale: null, x: 0, y: 0 });

  const onWheel = (e: ReactWheelEvent) => {
    if (kind !== 'image' || !natural) return;
    const r = stageRef.current!.getBoundingClientRect();
    zoomAt(scale * (e.deltaY < 0 ? 1.2 : 1 / 1.2), e.clientX - r.left, e.clientY - r.top);
  };

  const onDown = (e: ReactPointerEvent) => {
    if (kind !== 'image' || e.button !== 0) return;
    drag.current = { x: e.clientX, y: e.clientY, ox: view.x, oy: view.y, moved: false };
    (e.target as Element).setPointerCapture?.(e.pointerId);
  };
  const onMove = (e: ReactPointerEvent) => {
    const d = drag.current;
    if (!d) return;
    const dx = e.clientX - d.x;
    const dy = e.clientY - d.y;
    if (!d.moved && Math.abs(dx) + Math.abs(dy) < 3) return;
    d.moved = true;
    setView((v) => ({ scale: v.scale ?? fitScale, x: d.ox + dx, y: d.oy + dy }));
  };
  const onUp = () => {
    drag.current = null;
  };

  const onDouble = (e: React.MouseEvent) => {
    if (kind !== 'image' || !natural) return;
    if (view.scale === null && fitScale < 1) {
      const r = stageRef.current!.getBoundingClientRect();
      zoomAt(1, e.clientX - r.left, e.clientY - r.top);
    } else fit();
  };

  const onKey = (e: React.KeyboardEvent) => {
    if (kind !== 'image' || !natural || e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === '0') fit();
    else if (e.key === '1') zoomAt(1);
    else if (e.key === '+' || e.key === '=') zoomAt(scale * 1.2);
    else if (e.key === '-') zoomAt(scale / 1.2);
    else return;
    e.preventDefault();
  };

  const copy = async () => {
    const img = imgRef.current;
    if (!img) return;
    try {
      const w = img.naturalWidth || natural?.w || 1024;
      const h = img.naturalHeight || natural?.h || 1024;
      const c = document.createElement('canvas');
      c.width = w;
      c.height = h;
      c.getContext('2d')!.drawImage(img, 0, 0, w, h);
      await hub.copyImage(c.toDataURL('image/png'));
      setNote('Image copied');
    } catch (e) {
      setNote(errorText(e));
    }
  };

  const url = stat ? mediaUrl(path, stat.mtime) : '';
  const ext = (/\.([a-z0-9]+)$/i.exec(path)?.[1] ?? '').toUpperCase();
  const facts = [
    natural ? `${natural.w} × ${natural.h}` : '',
    kind !== 'image' && duration ? durationText(duration) : '',
    stat?.size ? sizeText(stat.size) : '',
    ext,
    stat ? `changed ${timeAgo(stat.mtime)}` : '',
  ].filter(Boolean);

  const left = natural ? box.w / 2 + view.x - (natural.w * scale) / 2 : 0;
  const top = natural ? box.h / 2 + view.y - (natural.h * scale) / 2 : 0;

  return (
    <section className="editor-pane media-pane" onKeyDown={onKey} tabIndex={-1}>
      <div className="editor-head">
        <span className="editor-name truncate" title={path}>
          {baseName(path)}
        </span>
        <span className="editor-space" />
        <div className="editor-actions">
          {kind === 'image' && natural && (
            <span className="media-zoom">
              <button className={`btn small ghost ${view.scale === null ? 'on' : ''}`} onClick={fit} title="Fit into the pane (0)">
                Fit
              </button>
              <button className={`btn small ghost ${view.scale !== null && Math.abs(scale - 1) < 0.001 ? 'on' : ''}`} onClick={() => zoomAt(1)} title="Actual size (1)">
                100%
              </button>
              <span className="media-pct">{Math.round(scale * 100)}%</span>
            </span>
          )}
          {onAsk && (
            <button className="btn small ghost" onClick={() => onAsk(`About the ${kind} ${path}: `)} title={`Writes this file's path into the terminal, so you only add what ${agent} should do with it`}>
              Ask {agent}
            </button>
          )}
          {kind === 'image' && natural && (
            <button className="icon-btn subtle" onClick={() => void copy()} title="Copy the image, to paste it anywhere" aria-label="Copy image">
              <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true">
                <rect x="5" y="5" width="9" height="9" rx="1.6" fill="none" stroke="currentColor" strokeWidth="1.4" />
                <path d="M11 3.2V3a1 1 0 0 0-1-1H3a1 1 0 0 0-1 1v7a1 1 0 0 0 1 1h.2" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
              </svg>
            </button>
          )}
          {!remote && (
            <>
              <button className="icon-btn subtle" onClick={() => void hub.showInFolder(path)} title="Show in folder" aria-label="Show in folder">
                <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true">
                  <path d="M1.8 4.2c0-.7.5-1.2 1.2-1.2h3l1.5 1.6H13c.7 0 1.2.5 1.2 1.2v6.4c0 .7-.5 1.2-1.2 1.2H3c-.7 0-1.2-.5-1.2-1.2z" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" />
                </svg>
              </button>
              <button className="icon-btn subtle" onClick={() => void hub.openFolder(path)} title="Open with the program your computer uses for this file" aria-label="Open outside">
                <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true">
                  <path d="M9 2.5h4.5V7M13.3 2.7 7.5 8.5M12 9.5V13a.9.9 0 0 1-.9.9H3a.9.9 0 0 1-.9-.9V4.9A.9.9 0 0 1 3 4h3.5" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              </button>
            </>
          )}
          <button className="icon-btn subtle" onClick={onClose} title="Close preview" aria-label="Close preview">
            <CloseIcon />
          </button>
        </div>
      </div>
      <div
        ref={stageRef}
        className={`media-stage k-${kind} ${drag.current?.moved ? 'dragging' : ''} ${view.scale !== null || fitScale < 1 ? 'zoomable' : ''}`}
        onWheel={onWheel}
        onPointerDown={onDown}
        onPointerMove={onMove}
        onPointerUp={onUp}
        onPointerCancel={onUp}
        onDoubleClick={onDouble}
      >
        {missing && <div className="media-msg">This file is not there anymore. It may have been moved or deleted.</div>}
        {!missing && failed && (
          <div className="media-msg">
            This {kind} can not be shown here; the format may not be supported.
            {!remote && (
              <button className="btn small" onClick={() => void hub.openFolder(path)}>
                Open outside
              </button>
            )}
          </div>
        )}
        {!missing && !failed && url && kind === 'image' && (
          <img
            ref={imgRef}
            key={url}
            src={url}
            alt={baseName(path)}
            crossOrigin="anonymous"
            draggable={false}
            className={scale >= 3 ? 'pixelated' : ''}
            style={natural ? { left, top, width: natural.w * scale, height: natural.h * scale } : { visibility: 'hidden' }}
            onLoad={(e) => {
              const i = e.currentTarget;
              setNatural({ w: i.naturalWidth || 1024, h: i.naturalHeight || 1024 });
            }}
            onError={() => setFailed(true)}
          />
        )}
        {!missing && !failed && url && kind === 'video' && (
          <video
            key={url}
            src={url}
            controls
            playsInline
            onLoadedMetadata={(e) => {
              setNatural({ w: e.currentTarget.videoWidth, h: e.currentTarget.videoHeight });
              setDuration(e.currentTarget.duration);
            }}
            onError={() => setFailed(true)}
          />
        )}
        {!missing && !failed && url && kind === 'audio' && (
          <div className="media-audio">
            <svg width="56" height="56" viewBox="0 0 24 24" aria-hidden="true">
              <path d="M9 18V5l11-2v13" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" />
              <circle cx="6" cy="18" r="3" fill="none" stroke="currentColor" strokeWidth="1.5" />
              <circle cx="17" cy="16" r="3" fill="none" stroke="currentColor" strokeWidth="1.5" />
            </svg>
            <audio key={url} src={url} controls onLoadedMetadata={(e) => setDuration(e.currentTarget.duration)} onError={() => setFailed(true)} />
          </div>
        )}
        {!missing && !stat && <div className="media-msg">Opening…</div>}
        {note && <div className="media-note">{note}</div>}
      </div>
      <div className="media-foot">
        <span className="truncate" title={path}>
          {facts.join(' · ')}
        </span>
        {kind === 'image' && natural && <span className="media-hint">Scroll to zoom · drag to move · double-click for actual size</span>}
      </div>
    </section>
  );
}

function samePath(a: string, b: string) {
  return hub.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
}

/** Small square thumbnails of the newest images and videos; a click opens one in the preview. */
export function MediaStrip({ files, openPath, onOpen }: { files: { path: string; mtime: number; size: number }[]; openPath: string | null; onOpen: (p: string) => void }) {
  return (
    <div className="media-strip">
      {files.map((f) => {
        const k = mediaKind(f.path);
        const on = !!openPath && samePath(openPath, f.path);
        return (
          <button key={f.path} className={`media-tile ${on ? 'on' : ''}`} onClick={() => onOpen(f.path)} title={`${f.path}\n${sizeText(f.size)} · changed ${timeAgo(f.mtime)}`}>
            {k === 'image' && <img src={mediaUrl(f.path, f.mtime)} alt="" loading="lazy" draggable={false} />}
            {k === 'video' && <video src={mediaUrl(f.path, f.mtime) + '#t=0.1'} preload="metadata" muted />}
            {k === 'audio' && (
              <svg width="22" height="22" viewBox="0 0 24 24" aria-hidden="true">
                <path d="M9 18V5l11-2v13" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" />
                <circle cx="6" cy="18" r="3" fill="none" stroke="currentColor" strokeWidth="1.6" />
                <circle cx="17" cy="16" r="3" fill="none" stroke="currentColor" strokeWidth="1.6" />
              </svg>
            )}
            {k === 'video' && (
              <span className="media-play" aria-hidden="true">
                <svg width="10" height="10" viewBox="0 0 10 10"><path d="M2 1l7 4-7 4z" fill="currentColor" /></svg>
              </span>
            )}
            <span className="media-tile-name">{baseName(f.path)}</span>
          </button>
        );
      })}
    </div>
  );
}
