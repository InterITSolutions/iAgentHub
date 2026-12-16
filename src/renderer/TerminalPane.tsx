import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import { Terminal, type ITheme } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { WebLinksAddon } from '@xterm/addon-web-links';
import { Unicode11Addon } from '@xterm/addon-unicode11';
import { WebglAddon } from '@xterm/addon-webgl';
import { hub, isMac, isPageShown, onPageShown, subscribeTerminal } from './api';
import { mediaLinksOnRow } from './termLinks';

/** A mouse report in SGR form (agents that track the mouse, like Codex, turn it on). */
const MOUSE_REPORT = /\x1b\[<(\d+);\d+;\d+[Mm]/g;

/**
 * Leaves out reports of the pointer moving with no button down. An agent that tracks every move (Codex)
 * would otherwise get one for each cell the pointer crosses, and redraw for it.
 */
export function withoutPointerMoves(d: string): string {
  if (!d.includes('\x1b[<')) return d;
  return d.replace(MOUSE_REPORT, (m, b: string) => {
    const code = Number(b);
    return code & 32 && (code & 3) === 3 ? '' : m;
  });
}

const THEME: ITheme = {
  background: '#0b0c0e',
  foreground: '#e2e3e6',
  cursor: '#e2e3e6',
  cursorAccent: '#0b0c0e',
  selectionBackground: '#3a3d44',
  black: '#1e2024',
  red: '#f07178',
  green: '#74d39a',
  yellow: '#f4b740',
  blue: '#7aa2f7',
  magenta: '#c49cf2',
  cyan: '#56c2e6',
  white: '#c8cfdc',
  brightBlack: '#62666e',
  brightRed: '#ff8a91',
  brightGreen: '#93e3b2',
  brightYellow: '#ffd27a',
  brightBlue: '#9db9ff',
  brightMagenta: '#dab8ff',
  brightCyan: '#86dcf5',
  brightWhite: '#f3f5f9',
};

let fontsReady: Promise<unknown> | null = null;
function loadFonts() {
  fontsReady ??= Promise.all([
    document.fonts.load('13px "JetBrains Mono"'),
    document.fonts.load('bold 13px "JetBrains Mono"'),
  ]).catch(() => {});
  return fontsReady;
}

interface Props {
  id: string;
  visible: boolean;
  /** The terminal that gets the keyboard (the selected instance). */
  focused?: boolean;
  /** Position inside the stage when several terminals are shown side by side. */
  box?: CSSProperties;
  fontSize?: number;
  /** Drawn by the graphics card while shown (default on). */
  gpu?: boolean;
  onSize: (cols: number, rows: number) => void;
  onFocus?: () => void;
  /** A path to an image, video or sound was clicked in the terminal. */
  onOpenPath?: (paths: string[]) => void;
  /** Files were dropped or pasted into the terminal (their paths, already typed in). */
  onAttach?: (paths: string[]) => void;
  /**
   * Shows the instance at the size its program runs at, made smaller to fit, and never changes that size: for a view
   * beside the one where you work with it (the overview), so the two do not take the size from each other.
   */
  mirror?: boolean;
  /** With mirror: fit the width and show the bottom lines (a small look), not the whole screen made tiny. */
  tail?: boolean;
}

export function TerminalPane({ id, visible, focused = true, box, fontSize = 13, gpu = true, onSize, onFocus, onOpenPath, onAttach, mirror = false, tail = false }: Props) {
  const mirrorRef = useRef(mirror);
  const tailRef = useRef(tail);
  tailRef.current = tail;
  mirrorRef.current = mirror;
  const hostRef = useRef<HTMLDivElement>(null);
  const termRef = useRef<Terminal | null>(null);
  const fitRef = useRef<(() => void) | null>(null);
  const onSizeRef = useRef(onSize);
  onSizeRef.current = onSize;
  const onFocusRef = useRef(onFocus);
  onFocusRef.current = onFocus;
  const onPathRef = useRef(onOpenPath);
  onPathRef.current = onOpenPath;
  const onAttachRef = useRef(onAttach);
  onAttachRef.current = onAttach;
  const fontRef = useRef(fontSize);
  fontRef.current = fontSize;
  const visibleRef = useRef(visible);
  visibleRef.current = visible;
  const gpuRef = useRef(gpu);
  gpuRef.current = gpu;
  /** Gives the instance this terminal's size again (see take below). */
  const takeRef = useRef<((force?: boolean) => void) | null>(null);
  /** Turns drawing by the graphics card on or off for this terminal. */
  const glRef = useRef<((on: boolean) => void) | null>(null);

  useEffect(() => {
    let disposed = false;
    let cleanup = () => {};

    void loadFonts().then(() => {
      if (disposed || !hostRef.current) return;
      const term = new Terminal({
        fontFamily: '"JetBrains Mono", Consolas, Menlo, monospace',
        fontSize: fontRef.current,
        lineHeight: 1.18,
        cursorBlink: true,
        scrollback: 10000,
        allowProposedApi: true,
        macOptionIsMeta: true,
        theme: THEME,
      });
      const fit = new FitAddon();
      term.loadAddon(fit);
      term.loadAddon(new WebLinksAddon((_e, uri) => void hub.openExternal(uri)));
      term.loadAddon(new Unicode11Addon());
      // Paths to images, videos and sounds become links that open the preview next to the terminal.
      const linkSub = term.registerLinkProvider({
        provideLinks(y, callback) {
          const buf = term.buffer.active;
          const row = (r: number) => {
            const l = r >= 0 ? buf.getLine(r) : undefined;
            return l ? { text: l.translateToString(false), wrapped: l.isWrapped } : undefined;
          };
          const links = mediaLinksOnRow(row, term.cols, y).map((l) => ({
            range: { start: { x: l.startX, y }, end: { x: l.endX, y } },
            text: l.paths[0],
            decorations: { underline: true, pointerCursor: true },
            activate: () => onPathRef.current?.(l.paths),
          }));
          callback(links.length ? links : undefined);
        },
      });
      term.unicode.activeVersion = '11';
      term.open(hostRef.current);
      termRef.current = term;
      // Drawn by the graphics card while it is shown: full-screen agents (Codex) redraw much more than Claude.
      // Hidden terminals give it up: a window has only about 16 of them, and with 30 instances the oldest
      // would be lost and made again over and over. Without it, the plain renderer is used.
      let gl: WebglAddon | null = null;
      // The two ways of drawing give a cell a slightly different width (the graphics card rounds it to whole screen
      // pixels), so the same columns take a different width: the terminal on screen is fitted again after a change.
      // Not while the window is hidden: nobody sees it, and the agent would redraw for nothing.
      const refitShown = () => {
        if (visibleRef.current && isPageShown()) fitRef.current?.();
      };
      const setGl = (on: boolean) => {
        if (on && !gl) {
          try {
            const a = new WebglAddon();
            a.onContextLoss(() => {
              if (gl === a) gl = null;
              a.dispose();
              refitShown();
            });
            term.loadAddon(a);
            gl = a;
          } catch {
            gl = null;
          }
          refitShown();
        } else if (!on && gl) {
          const a = gl;
          gl = null;
          a.dispose();
          refitShown();
        }
      };
      glRef.current = setGl;
      setGl(visibleRef.current && gpuRef.current && isPageShown());

      // A mirror keeps the size of the program and is made smaller to fit its place.
      const scaleMirror = () => {
        const el = hostRef.current;
        const outer = term.element;
        const screen = outer?.querySelector<HTMLElement>('.xterm-screen');
        if (!el || !outer || !screen || !screen.offsetWidth || !screen.offsetHeight) return;
        const cs = getComputedStyle(el);
        const w = el.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
        const h = el.clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom);
        const tailOnly = tailRef.current;
        const scale = Math.max(0.2, Math.min(1, w / screen.offsetWidth, tailOnly ? 1 : h / screen.offsetHeight));
        const small = scale < 0.999;
        // A small look shows the lines up to where the program writes now (its cursor), the rest above cut off.
        const rowH = screen.offsetHeight / Math.max(1, term.rows);
        const upTo = Math.min(term.rows, term.buffer.active.cursorY + 2) * rowH * scale;
        const lift = tailOnly ? Math.min(0, h - upTo) : 0;
        outer.style.transformOrigin = '0 0';
        outer.style.transform = small || lift ? `translateY(${lift}px) scale(${scale})` : '';
        outer.style.width = small ? `${screen.offsetWidth}px` : '';
        outer.style.height = small ? `${screen.offsetHeight}px` : '';
      };
      let tailFrame = 0;
      const followCursor = term.onCursorMove(() => {
        if (!tailRef.current || !follow || tailFrame) return;
        tailFrame = requestAnimationFrame(() => {
          tailFrame = 0;
          scaleMirror();
        });
      });
      const unscale = () => {
        const outer = term.element;
        if (!outer) return;
        outer.style.transform = '';
        outer.style.width = '';
        outer.style.height = '';
      };
      /**
       * The same instance can be on screen twice (the main window and the overview on another screen). The one you
       * use gives it its size; the other follows that size, made smaller when it does not fit, until you use it.
       */
      let follow = mirrorRef.current;
      /** The size this terminal last gave the instance. */
      let mine = { cols: 0, rows: 0 };
      const doFit = () => {
        const el = hostRef.current;
        if (!el || el.offsetWidth === 0 || el.offsetHeight === 0) return;
        if (follow) {
          scaleMirror();
          return;
        }
        const dims = fit.proposeDimensions();
        if (!dims || !Number.isFinite(dims.cols) || !Number.isFinite(dims.rows)) return;
        if (dims.cols !== term.cols || dims.rows !== term.rows) fit.fit();
        mine = { cols: term.cols, rows: term.rows };
        hub.resize(id, term.cols, term.rows);
        onSizeRef.current(term.cols, term.rows);
      };
      fitRef.current = doFit;
      /** You use this one: it gives the instance its own size again (always when forced, else only while it follows). */
      const take = (force = false) => {
        if (mirrorRef.current || (!follow && !force)) return;
        if (follow) {
          follow = false;
          unscale();
        }
        doFit();
      };
      takeRef.current = take;

      // Live chunks are positioned by offset, so the snapshot and the stream join without gaps or repeats.
      let end = -1;
      const queue: [number, string][] = [];
      const write = (start: number, data: string) => {
        if (end < 0) {
          queue.push([start, data]);
          return;
        }
        const stop = start + data.length;
        if (stop <= end) return;
        term.write(start < end ? data.slice(end - start) : data);
        end = stop;
      };
      const unsub = subscribeTerminal(id, write, () => term.reset());
      /** Shows the instance at the size another view gave it. */
      const followSize = (cols?: number, rows?: number) => {
        if (!cols || !rows) return;
        follow = true;
        if (cols !== term.cols || rows !== term.rows) term.resize(cols, rows);
        requestAnimationFrame(scaleMirror);
      };
      const offSize = hub.onSize((sz) => {
        if (sz.id !== id || (sz.cols === mine.cols && sz.rows === mine.rows)) return;
        followSize(sz.cols, sz.rows);
      });
      void hub.snapshot(id).then((s) => {
        if (disposed) return;
        if (mirrorRef.current) followSize(s.cols, s.rows);
        term.write(s.data);
        end = s.end;
        for (const [st, d] of queue) write(st, d);
        queue.length = 0;
      });

      term.onData((d) => {
        const out = withoutPointerMoves(d);
        if (!out) return;
        take();
        hub.write(id, out);
      });
      term.textarea?.addEventListener('focus', () => {
        take();
        onFocusRef.current?.();
      });
      term.onBinary((d) => hub.write(id, d));

      // Paths go in quoted when they have spaces; Claude and Codex attach the images among them.
      const typePaths = (paths: string[]) => {
        if (!paths.length) return;
        term.paste(paths.map((p) => (/\s/.test(p) ? `"${p}"` : p)).join(' ') + ' ');
        term.focus();
        onAttachRef.current?.(paths);
      };
      // Text is pasted as it is. A copied image is saved to a file and its path typed in, which works
      // the same for every agent; files copied in Explorer or Finder come in as their paths.
      const pasteFromClipboard = () =>
        void hub.clipboardRead().then(async (t) => {
          if (t) term.paste(t);
          else typePaths(await hub.clipboardFiles().catch(() => []));
        });

      term.attachCustomKeyEventHandler((ev) => {
        if (ev.type !== 'keydown') return true;
        // Shift+Enter: new line in Claude's prompt instead of sending it.
        if (ev.key === 'Enter' && ev.shiftKey && !ev.ctrlKey && !ev.altKey && !ev.metaKey) {
          ev.preventDefault();
          hub.write(id, '\x1b\r');
          return false;
        }
        if (isMac) return true;
        const k = ev.key.toLowerCase();
        if (ev.ctrlKey && !ev.altKey && k === 'c' && (ev.shiftKey || term.hasSelection())) {
          ev.preventDefault();
          if (term.hasSelection()) {
            void hub.clipboardWrite(term.getSelection());
            term.clearSelection();
          }
          return false;
        }
        if (ev.ctrlKey && !ev.altKey && k === 'v') {
          ev.preventDefault();
          pasteFromClipboard();
          return false;
        }
        return true;
      });

      const onContext = (ev: MouseEvent) => {
        ev.preventDefault();
        if (term.hasSelection()) {
          void hub.clipboardWrite(term.getSelection());
          term.clearSelection();
        } else {
          pasteFromClipboard();
        }
      };
      hostRef.current.addEventListener('contextmenu', onContext);
      // The right button copies or pastes (above). An agent that tracks the mouse (Codex) must not get the click
      // as well: it would paste a second time. Caught before the terminal sees it.
      const onRightButton = (ev: MouseEvent) => {
        if (ev.button === 2) ev.stopPropagation();
      };
      hostRef.current.addEventListener('mousedown', onRightButton, true);
      hostRef.current.addEventListener('mouseup', onRightButton, true);
      // Files dropped on the terminal are typed in as paths; the agent opens them (images too).
      const onDragOver = (ev: DragEvent) => {
        if (ev.dataTransfer?.types.includes('Files')) {
          ev.preventDefault();
          ev.dataTransfer.dropEffect = 'copy';
        }
      };
      const onDrop = (ev: DragEvent) => {
        const files = [...(ev.dataTransfer?.files ?? [])];
        if (!files.length) return;
        ev.preventDefault();
        ev.stopPropagation();
        // A file from a browser has no path on disk: save it first.
        void Promise.all(files.map(async (f) => hub.pathForFile(f) || (await hub.saveDropped(f.name, new Uint8Array(await f.arrayBuffer())))))
          .then((paths) => typePaths(paths.filter(Boolean)))
          .catch((e) => console.error('[drop]', e));
      };
      // Capture, so nothing inside the terminal swallows the events first.
      hostRef.current.addEventListener('dragover', onDragOver, true);
      hostRef.current.addEventListener('drop', onDrop, true);

      const ro = new ResizeObserver(() => doFit());
      ro.observe(hostRef.current);
      // Shown: it gives the instance its size (even when the size of another view came first); hidden: it follows.
      requestAnimationFrame(() => (visibleRef.current ? take(true) : doFit()));
      // Another view showed this instance at its own size: the terminal on screen sets it back to its own.
      // Or another view let it go: the one on screen takes it again.
      const refit = (ev: Event) => {
        const only = (ev as CustomEvent<string | undefined>).detail;
        if (visibleRef.current && (!only || only === id)) take(true);
      };
      window.addEventListener(REFIT_EVENT, refit);

      cleanup = () => {
        // It gave the instance its size: another view of it on screen (another window too) takes it now.
        if (!follow && mine.cols) hub.refitAll(id);
        takeRef.current = null;
        unsub();
        offSize();
        window.removeEventListener(REFIT_EVENT, refit);
        linkSub.dispose();
        followCursor.dispose();
        cancelAnimationFrame(tailFrame);
        ro.disconnect();
        hostRef.current?.removeEventListener('contextmenu', onContext);
        hostRef.current?.removeEventListener('mousedown', onRightButton, true);
        hostRef.current?.removeEventListener('mouseup', onRightButton, true);
        hostRef.current?.removeEventListener('dragover', onDragOver, true);
        hostRef.current?.removeEventListener('drop', onDrop, true);
        glRef.current = null;
        term.dispose();
        termRef.current = null;
        fitRef.current = null;
      };
    });

    return () => {
      disposed = true;
      cleanup();
    };
  }, [id]);

  useEffect(() => {
    const t = termRef.current;
    if (!t || t.options.fontSize === fontSize) return;
    t.options.fontSize = fontSize;
    fitRef.current?.();
  }, [fontSize]);

  // The whole window hidden (minimised, Remote Desktop disconnected): no graphics card until it is back and settled.
  const [pageOn, setPageOn] = useState(isPageShown);
  useEffect(() => onPageShown(setPageOn), []);
  // Shown: drawn by the graphics card. Hidden for a while: it gives that up (switching back and forth keeps it).
  // Before the screen is drawn, so the terminal shown is already drawn the right way and at the right size.
  useLayoutEffect(() => {
    if (!gpu || !pageOn) {
      glRef.current?.(false);
      return;
    }
    if (visible) {
      glRef.current?.(true);
      return;
    }
    const t = setTimeout(() => glRef.current?.(false), 8000);
    return () => clearTimeout(t);
  }, [visible, gpu, pageOn]);

  // Fitted as soon as it is shown, before the screen is drawn. Waiting for the next frame was not enough: the window
  // was resized while it was hidden, or no frame came (Windows took the window for hidden), and a terminal taller or
  // wider than its place was shown.
  useLayoutEffect(() => {
    if (visible) takeRef.current?.(true);
  }, [visible]);

  // Every pane refits when the layout changes.
  const boxKey = box ? JSON.stringify(box) : '';
  useEffect(() => {
    if (!visible) return;
    const r = requestAnimationFrame(() => fitRef.current?.());
    return () => cancelAnimationFrame(r);
  }, [boxKey, visible]);

  useEffect(() => {
    if (!visible || !focused) return;
    const r = requestAnimationFrame(() => {
      takeRef.current?.(true);
      termRef.current?.focus();
    });
    return () => cancelAnimationFrame(r);
  }, [visible, focused]);

  return <div className={`term-host ${box ? 'in-grid' : ''} ${focused ? 'is-focused' : ''} ${visible ? 'is-visible' : ''}`} style={box} ref={hostRef} onMouseDown={() => {
    takeRef.current?.();
    onFocusRef.current?.();
  }} />;
}

const REFIT_EVENT = 'iagenthub-refit';

/**
 * Every terminal on screen gives its instance its own size again (after another view showed one at a different size);
 * with an id, only the terminals of that instance.
 */
export function refitTerminals(id?: string) {
  window.dispatchEvent(new CustomEvent(REFIT_EVENT, { detail: id }));
}

export function focusTerminalSoon() {
  requestAnimationFrame(() => {
    const ta = document.querySelector<HTMLTextAreaElement>('.term-host.is-visible.is-focused .xterm-helper-textarea');
    ta?.focus({ preventScroll: true });
  });
}
