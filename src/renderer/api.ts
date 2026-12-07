import type { HubApi } from '../shared/types';

declare global {
  interface Window {
    hub: HubApi;
  }
}

export const hub = window.hub;
export const isMac = hub.platform === 'darwin';

type DataHandler = (start: number, data: string) => void;
const dataHandlers = new Map<string, DataHandler>();
const resetHandlers = new Map<string, () => void>();

let dataBytes = 0;
hub.onData((c) => {
  dataBytes += c.data.length;
  dataHandlers.get(c.id)?.(c.start, c.data);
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
hub.onReset((id) => resetHandlers.get(id)?.());

export function subscribeTerminal(id: string, onData: DataHandler, onReset: () => void): () => void {
  dataHandlers.set(id, onData);
  resetHandlers.set(id, onReset);
  return () => {
    if (dataHandlers.get(id) === onData) dataHandlers.delete(id);
    if (resetHandlers.get(id) === onReset) resetHandlers.delete(id);
  };
}

/** Error text without Electron's "Error invoking remote method" prefix. */
export function errorText(e: unknown): string {
  const msg = e instanceof Error ? e.message : String(e);
  return msg.replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
}
