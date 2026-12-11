import type { HubApi } from '../shared/types';

declare global {
  interface Window {
    hub: HubApi;
  }
}

export const hub = window.hub;
export const isMac = hub.platform === 'darwin';

type DataHandler = (start: number, data: string) => void;
// More than one terminal can show an instance (its own, and the chat opened in the Overview).
const dataHandlers = new Map<string, Set<DataHandler>>();
const resetHandlers = new Map<string, Set<() => void>>();

let dataBytes = 0;
hub.onData((c) => {
  dataBytes += c.data.length;
  for (const f of dataHandlers.get(c.id) ?? []) f(c.start, c.data);
});

// The window checks itself four times a second; when it was blocked for a second or more, iAgentHub's log notes it.
{
  let last = performance.now();
  // A hidden or covered window gets its timers slowed to once a minute on purpose: that is not a freeze.
  let shownAgain = 0;
  document.addEventListener('visibilitychange', () => (shownAgain = performance.now()));
  setInterval(() => {
    const now = performance.now();
    const late = Math.round(now - last - 250);
    last = now;
    const bytes = dataBytes;
    dataBytes = 0;
    if (late < 1000 || document.hidden || now - shownAgain < late + 500) return;
    const terms = document.querySelectorAll('.term-host').length;
    const shown = document.querySelectorAll('.term-host.is-visible').length;
    const gl = document.querySelectorAll('.term-host canvas').length;
    hub.logReport('freeze', `The window did not respond for ${late} ms. Terminals: ${terms}, shown: ${shown}, canvases: ${gl}. Output received meanwhile: ${Math.round(bytes / 1024)} KB.`);
  }, 250);
}
hub.onReset((id) => {
  for (const f of resetHandlers.get(id) ?? []) f();
});

/**
 * Whether the window is on screen, settled: false at once when it is hidden (minimised, or Remote Desktop
 * disconnected), true again 3 s after it shows. Terminals give up the graphics card while it is false: on a
 * Remote Desktop reconnect Windows rebuilds the screen, and drawing layers kept through that held the window up.
 */
let pageShown = !document.hidden;
const pageListeners = new Set<(on: boolean) => void>();
{
  let t: ReturnType<typeof setTimeout> | undefined;
  const set = (on: boolean) => {
    if (pageShown === on) return;
    pageShown = on;
    hub.logReport('screen', on ? 'The window is shown again; terminals draw with the graphics card again.' : 'The window is hidden; terminals give up the graphics card until it shows again.');
    for (const f of pageListeners) f(on);
  };
  document.addEventListener('visibilitychange', () => {
    clearTimeout(t);
    if (document.hidden) set(false);
    else t = setTimeout(() => set(!document.hidden), 3000);
  });
}
export function onPageShown(f: (on: boolean) => void): () => void {
  pageListeners.add(f);
  return () => pageListeners.delete(f);
}
export const isPageShown = () => pageShown;

export function subscribeTerminal(id: string, onData: DataHandler, onReset: () => void): () => void {
  const add = <T,>(m: Map<string, Set<T>>, f: T) => {
    let set = m.get(id);
    if (!set) m.set(id, (set = new Set()));
    set.add(f);
    return () => {
      set.delete(f);
      if (!set.size && m.get(id) === set) m.delete(id);
    };
  };
  const offData = add(dataHandlers, onData);
  const offReset = add(resetHandlers, onReset);
  return () => {
    offData();
    offReset();
  };
}

/** Error text without Electron's "Error invoking remote method" prefix. */
export function errorText(e: unknown): string {
  const msg = e instanceof Error ? e.message : String(e);
  return msg.replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
}
