import { useEffect, useRef } from 'react';
import { Terminal, type ITheme } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { WebLinksAddon } from '@xterm/addon-web-links';
import { Unicode11Addon } from '@xterm/addon-unicode11';
import { hub, isMac, subscribeTerminal } from './api';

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

export type Slot = 'full' | 'left' | 'right';

interface Props {
  id: string;
  visible: boolean;
  slot?: Slot;
  fontSize?: number;
  onSize: (cols: number, rows: number) => void;
  onFocus?: () => void;
}

export function TerminalPane({ id, visible, slot = 'full', fontSize = 13, onSize, onFocus }: Props) {
  const hostRef = useRef<HTMLDivElement>(null);
  const termRef = useRef<Terminal | null>(null);
  const fitRef = useRef<(() => void) | null>(null);
  const onSizeRef = useRef(onSize);
  onSizeRef.current = onSize;
  const onFocusRef = useRef(onFocus);
  onFocusRef.current = onFocus;
  const fontRef = useRef(fontSize);
  fontRef.current = fontSize;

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
      term.unicode.activeVersion = '11';
      term.open(hostRef.current);
      termRef.current = term;

      const doFit = () => {
        const el = hostRef.current;
        if (!el || el.offsetWidth === 0 || el.offsetHeight === 0) return;
        const dims = fit.proposeDimensions();
        if (!dims || !Number.isFinite(dims.cols) || !Number.isFinite(dims.rows)) return;
        if (dims.cols !== term.cols || dims.rows !== term.rows) fit.fit();
        hub.resize(id, term.cols, term.rows);
        onSizeRef.current(term.cols, term.rows);
      };
      fitRef.current = doFit;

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
      void hub.snapshot(id).then((s) => {
        if (disposed) return;
        term.write(s.data);
        end = s.end;
        for (const [st, d] of queue) write(st, d);
        queue.length = 0;
      });

      term.onData((d) => hub.write(id, d));
      term.textarea?.addEventListener('focus', () => onFocusRef.current?.());
      term.onBinary((d) => hub.write(id, d));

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
          void hub.clipboardRead().then((t) => t && term.paste(t));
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
          void hub.clipboardRead().then((t) => t && term.paste(t));
        }
      };
      hostRef.current.addEventListener('contextmenu', onContext);

      const ro = new ResizeObserver(() => doFit());
      ro.observe(hostRef.current);
      requestAnimationFrame(doFit);

      cleanup = () => {
        unsub();
        ro.disconnect();
        hostRef.current?.removeEventListener('contextmenu', onContext);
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

  // Both panes refit when the layout switches between one and two terminals.
  useEffect(() => {
    if (!visible) return;
    const r = requestAnimationFrame(() => fitRef.current?.());
    return () => cancelAnimationFrame(r);
  }, [slot, visible]);

  useEffect(() => {
    if (!visible || slot === 'right') return;
    const r = requestAnimationFrame(() => {
      fitRef.current?.();
      termRef.current?.focus();
    });
    return () => cancelAnimationFrame(r);
  }, [visible]);

  return <div className={`term-host slot-${slot} ${visible ? 'is-visible' : ''}`} ref={hostRef} />;
}

export function focusTerminalSoon() {
  requestAnimationFrame(() => {
    const ta = document.querySelector<HTMLTextAreaElement>('.term-host.is-visible:not(.slot-right) .xterm-helper-textarea');
    ta?.focus();
  });
}
