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

hub.onData((c) => dataHandlers.get(c.id)?.(c.start, c.data));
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
